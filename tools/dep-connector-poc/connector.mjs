#!/usr/bin/env node
// dep connector — External Connector 0.2 PoC（Issue #69，可丢弃）
//
// 定位：数字员工平台与 SuperAgent Core 之间的协议进程。Core 以子进程
// 拉起本程序，stdin/stdout 走 NDJSON 协议 0.2；stdout 只写协议帧，
// 日志一律走 stderr。协议依据：上游 volcengine/OpenViking
// feat/vika@96c5e6c9 的 superagent/docs/connector-protocol.md、
// external-connector.md、packages/daemon/test/external-connector-fixture.mjs、
// packages/daemon/src/connectors/protocol.mjs。
//
// 本 PoC 只验证协议闭环，不接 SSM 生产状态机：
// - 平台任务以 EVENT 进入（事件由 submit.mjs 写入本地待发队列，
//   生产形态下该队列的写入方是平台后端）；
// - Core 经 outbox 回传的 action（message.reply）完整正文落本地状态
//   文件后才回 RESULT 成功（先持久化后确认）；
// - 接收去重按 Core 给的 idempotency_key；同键不同 payload 视为
//   冲突并报错，不静默成功；(instance, id) 入站去重是 Core 的职责，
//   本侧只保证事件 id 确定性、重发复用同一信封。
//
// 状态与队列的耐久口径（PR #73 CR 修订）：
// - state.json 损坏/不可读时 fail closed：拒绝启动并报错，绝不以
//   空账覆盖旧账；文件不存在才视为首次启动。
// - 内存状态只在 saveState 成功后才算提交：回传落库走 transact，
//   落盘失败回滚内存写入，重试不会误走「已存在」分支。
// - 待发队列是 queue/ 目录下的一事件一文件（tmp+rename 原子写），
//   connector 只在状态提交成功后才删除已处理文件，与 submit 并发
//   不丢事件；旧版 queue.json 仅作兼容排空（先原子 rename 到私有
//   处理文件再读，提交成功后才删）。
//
// 环境：
//   PERSONAL_AGENT_CONNECTOR_CONFIG  Core 注入的 JSON（channel/instance/
//     dataDir/tempDir/projectDir…）；external connector 的 id 在 instance 字段。
//   DEP_STATE_DIR     状态目录（默认 <dataDir>/dep-state 或 ./.dep-state）
//   DEP_POLL_MS       待发队列轮询间隔（默认 200）
//   DEP_REEMIT_MS     未确认事件的同 id 重发间隔（默认 10000；0=关闭）
//   DEP_ACTIVITY_URL  可选：daemon 观测面基址（如 http://127.0.0.1:PORT），
//     设置后轮询 /api/activity 做观测确认（口径见 correlate.mjs）。
//   DEP_ACTIVITY_TIMEOUT_MS  activity 单次请求超时（默认 5000）。

import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { correlate } from './correlate.mjs';
import { chatAttachmentCapability, chatAttachmentMessageId, chatAttachmentStorageKey, chatEventIdFor, verifiedAttachment, workOrderKeyPattern } from './text-attachment.mjs';

const PROTOCOL_VERSION = '0.2';
const CONNECTOR_VERSION = 'dep-poc/0.1.0';

const rawConfig = JSON.parse(process.env.PERSONAL_AGENT_CONNECTOR_CONFIG ?? '{}');
const NAME = process.env.DEP_CONNECTOR_NAME || rawConfig.instance || rawConfig.channel || 'dep';
import { nativePolicyReady, isFollowupEnvelope, routeGuardMatchesEnvelope } from "./bound-followup-policy.mjs";
const STATE_DIR = process.env.DEP_STATE_DIR
  || (rawConfig.dataDir ? path.join(rawConfig.dataDir, 'dep-state') : path.resolve('.dep-state'));
const POLL_MS = Number(process.env.DEP_POLL_MS || 200);
const REEMIT_MS = process.env.DEP_REEMIT_MS === undefined ? 10_000 : Number(process.env.DEP_REEMIT_MS);
const ACTIVITY_URL = process.env.DEP_ACTIVITY_URL || null;
const ACTIVITY_TIMEOUT_MS = Number(process.env.DEP_ACTIVITY_TIMEOUT_MS || 5_000);

fs.mkdirSync(STATE_DIR, { recursive: true });
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const QUEUE_FILE = path.join(STATE_DIR, 'queue.json'); // 旧版单文件队列，仅兼容排空
const QUEUE_DIR = path.join(STATE_DIR, 'queue'); // 一事件一文件
fs.mkdirSync(QUEUE_DIR, { recursive: true });

const log = (...args) => process.stderr.write(`[dep] ${args.join(' ')}\n`);
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const sha = (text) => createHash('sha256').update(String(text)).digest('hex');

// ---------------------------------------------------------------- 状态存储
function freshState() {
  return { events: {}, deliveries: {}, boundSeqs: {}, notes: [], activityCursor: 0, activityEpoch: null };
}
// fail closed：状态文件存在但损坏/形状不对时抛错拒绝启动，不覆盖旧账。
// 只有文件不存在（ENOENT）才视为首次启动。
function loadState() {
  let raw;
  try {
    raw = fs.readFileSync(STATE_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return freshState();
    throw new Error(`cannot read state file ${STATE_FILE}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`state file ${STATE_FILE} is corrupt (invalid JSON: ${error.message}); refusing to start, existing ledger left untouched`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || typeof parsed.events !== 'object' || parsed.events === null
    || typeof parsed.deliveries !== 'object' || parsed.deliveries === null) {
    throw new Error(`state file ${STATE_FILE} is corrupt (unexpected shape); refusing to start, existing ledger left untouched`);
  }
  return { ...freshState(), ...parsed };
}
let state;
try {
  state = loadState();
} catch (error) {
  process.stderr.write(`[dep] FATAL ${error.message}\n`);
  process.exit(2);
}
function saveState() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}
// 在事务内改状态：先改内存再落盘；落盘失败则回滚内存到改前快照并
// 抛错，调用方回 RESULT 失败 —— 重试时会重新走完整落库路径，而不
// 是误以为已持久化。durable commit 成功后内存才算数。
function transact(mutate) {
  const snapshot = JSON.stringify(state);
  try {
    const out = mutate();
    saveState();
    return out;
  } catch (error) {
    const restored = JSON.parse(snapshot);
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, restored);
    throw error;
  }
}
saveState();

// ------------------------------------------------------------ 事件 id 口径
// 确定性生成，禁止每次投递造新 UUID（connector-protocol.md 明文要求）。
export function eventIdFor(taskId, attempt) {
  return `dep-task-${taskId}-a${attempt}`;
}
export function followupIdFor(taskId, n) {
  return `dep-task-${taskId}-q${n}`;
}
export function messageIdFor(taskId, attempt) {
  return `${taskId}:a${attempt}`;
}

// ---------------------------------------------------------------- 队列合并
// 待发队列：queue/ 目录下一事件一文件（submit.mjs 以 tmp+rename 原子
// 写入 <事件id>.json）。合并规则：新 id 入册为 queued；同 id 同内容
// 忽略；同 id 不同内容保留原信封并告警（id 标识一次发生，内容不得
// 中途变更）。文件只在状态 transact 提交成功后才删除：提交失败时
// 文件保留、下一轮重试，不丢事件；与 submit 并发安全（一事件一文件
// 无共享写）。队列文件本身损坏时改名为 .invalid 隔离并告警，不阻塞
// 其余事件。旧版 queue.json（数组）仅作兼容排空：先原子 rename 到
// 本进程私有处理文件再读取，避免与 submit 的整表重写竞态，提交
// 成功后才删处理文件。
function mergeQueue() {
  const envelopes = [];
  const cleanup = [];
  // Recover all previously claimed legacy queue files, including those
  // left by a crash or a failed transaction in another process generation.
  if (fs.existsSync(QUEUE_FILE)) {
    const processing = `${QUEUE_FILE}.processing-${process.pid}-${Date.now()}`;
    fs.renameSync(QUEUE_FILE, processing);
  }
  for (const name of fs.readdirSync(STATE_DIR).filter(n => n.startsWith('queue.json.processing-'))) {
    const processing = path.join(STATE_DIR, name);
    const legacy = JSON.parse(fs.readFileSync(processing, 'utf8'));
    if (!Array.isArray(legacy) || legacy.some(e => !e || typeof e.id !== 'string')) {
      throw new Error(`invalid legacy queue ${name}; manual recovery required`);
    }
    envelopes.push(...legacy);
    cleanup.push(processing);
  }
  let files = [];
  try {
    files = fs.readdirSync(QUEUE_DIR).filter((name) => name.endsWith('.json')).sort();
  } catch { /* 队列目录暂不可读，下一轮重试 */ }
  for (const name of files) {
    const full = path.join(QUEUE_DIR, name);
    let envelope;
    try {
      envelope = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!envelope || typeof envelope.id !== 'string') throw new Error('envelope missing string id');
    } catch (error) {
      log('ERROR queue file corrupt, quarantined:', name, error.message);
      try { fs.renameSync(full, `${full}.invalid`); } catch { /* 保持原样，下一轮再试 */ }
      continue;
    }
    envelopes.push(envelope);
    cleanup.push(full);
  }
  if (envelopes.length === 0 && cleanup.length === 0) return;
  transact(() => {
    for (const envelope of envelopes) {
      const existing = state.events[envelope.id];
      if (!existing) {
        state.events[envelope.id] = {
          envelope, confirmation: 'unconfirmed', inboundSeq: null, taskId: null,
          binding: null, emittedAt: null, emitCount: 0, lastEmittedAt: null,
        };
        log('queued', envelope.id);
      } else if (sha(JSON.stringify(existing.envelope)) !== sha(JSON.stringify(envelope))) {
        log('WARN queue id conflict, keeping original envelope:', envelope.id);
      }
    }
  });
  for (const file of cleanup) {
    try { fs.unlinkSync(file); } catch { /* 已被处理或不存在，无妨 */ }
  }
}

// ---------------------------------------------------------------- 事件发出
let started = false;
let paused = false;
function emitRecord(rec) {
  if (isFollowupEnvelope(rec.envelope.id)) {
    const ready=nativePolicyReady(STATE_DIR);
    if ((rec.envelope.bound_followup===true || ready) &&
        (!ready || !routeGuardMatchesEnvelope(STATE_DIR,rec.envelope))) return;
  }
  const {bound_followup,...wire}=rec.envelope;
  write(wire);
  const now = Date.now();
  rec.emittedAt = rec.emittedAt ?? now;
  rec.lastEmittedAt = now;
  rec.emitCount += 1;
  saveState();
  log('emitted', rec.envelope.id, `attempt#${rec.emitCount}`);
}
function drainQueue() {
  if (!started || paused) return;
  try {
    mergeQueue();
  } catch (error) {
    log('ERROR queue merge failed, will retry next poll:', error.message);
    return;
  }
  const now = Date.now();
  for (const rec of Object.values(state.events)) {
    if (!rec.emittedAt) { emitRecord(rec); continue; }
    // 至少一次投递：未观测到确认且超过重发间隔时，以同一信封（同 id）重发；
    // Core 按 (instance, id) 去重，重发安全。确认口径是观测而非协议 ACK。
    if (REEMIT_MS > 0 && rec.confirmation === 'unconfirmed' && now - rec.lastEmittedAt >= REEMIT_MS) {
      emitRecord(rec);
    }
  }
}
setInterval(drainQueue, POLL_MS).unref();

// ------------------------------------------------------- activity 观测确认
// 仅当配置了 DEP_ACTIVITY_URL 时启用：轮询公开 activity feed（after 游标
// 直播尾），游标持久化在 state.activityCursor，重启后从游标续读。
// 单飞：上一轮未结束时跳过本轮，不并发重叠请求；每次请求带超时。
// epoch：feed 若带 epoch 且与已存纪元不同，说明会话纪元已切换、旧
// 游标窗口失效 —— 重置游标为 0 并记录，随后从头续读（每轮至多重置
// 一次）。缺口：返回的首条 id 大于游标+1 时，中间 activity 已滚出
// 窗口或被保留策略清理，不可恢复 —— 记 activity-gap note 并从实际
// 位置继续，不假装观测完整。hasNewer 时同轮续页（上限 10 页）。
let activityPollInFlight = false;
async function pollActivity() {
  if (!ACTIVITY_URL || activityPollInFlight) return;
  activityPollInFlight = true;
  try {
    const base = ACTIVITY_URL.replace(/\/$/, '');
    let epochResetDone = false;
    for (let page = 0; page < 10; page += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ACTIVITY_TIMEOUT_MS);
      let feed;
      try {
        const url = `${base}/api/activity?after=${state.activityCursor}&limit=100`;
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) { log('activity poll http', response.status); return; }
        feed = await response.json();
      } finally {
        clearTimeout(timer);
      }
      if (typeof feed.epoch === 'string' && feed.epoch) {
        if (state.activityEpoch && feed.epoch !== state.activityEpoch && !epochResetDone) {
          log('activity epoch changed:', state.activityEpoch, '->', feed.epoch, '; resetting cursor');
          transact(() => {
          state.notes.push({
            kind: 'activity-epoch-reset',
            detail: `activity epoch 由 ${state.activityEpoch} 变为 ${feed.epoch}，游标重置为 0 重新观测`,
          });
          // Preserve historical links but never match a new epoch against
          // an old seq. Freeze previously emitted events for manual reconciliation.
          state.observationHistory ??= [];
          state.observationHistory.push({
            epoch: state.activityEpoch,
            cursor: state.activityCursor,
            bindings: { ...state.boundSeqs },
            events: Object.values(state.events).filter(e => e.emittedAt).map(e => ({
              eventId: e.envelope.id, inboundSeq: e.inboundSeq,
              taskId: e.taskId, confirmation: e.confirmation,
            })),
          });
          state.boundSeqs = {};
          for (const rec of Object.values(state.events)) {
            if (!rec.emittedAt) continue;
            rec.inboundSeq = null;
            rec.taskId = null;
            rec.binding = null;
            rec.confirmation = 'reconciliation-required';
          }
          state.activityCursor = 0;
          state.activityEpoch = feed.epoch;
          });
          epochResetDone = true;
          continue;
        }
        if (feed.epoch !== state.activityEpoch) {
          transact(() => { state.activityEpoch = feed.epoch; });
        }
      }
      const activities = Array.isArray(feed.activities) ? feed.activities : [];
      if (activities.length === 0) return;
      transact(() => {
      const firstId = activities[0].id ?? 0;
      if (firstId > state.activityCursor + 1) {
        state.notes.push({
          kind: 'activity-gap',
          detail: `activity id ${state.activityCursor + 1}..${firstId - 1} 未被观测到（已滚出窗口或被清理），从 ${firstId} 继续；缺口内的确认不可恢复`,
        });
        log('activity gap detected: cursor', state.activityCursor, 'first observed id', firstId);
      }
      correlate(state, activities);
      const maxId = Math.max(...activities.map((a) => a.id ?? 0));
      if (maxId > state.activityCursor) state.activityCursor = maxId;
      });
      if (!feed.hasNewer) return;
    }
  } catch (error) {
    log('activity poll failed:', error.name === 'AbortError'
      ? `timeout after ${ACTIVITY_TIMEOUT_MS}ms`
      : error.message);
  } finally {
    activityPollInFlight = false;
  }
}
if (ACTIVITY_URL) setInterval(pollActivity, 2_000).unref();

// ---------------------------------------------------------------- 入站动作
// Core 经 outbox 发来的 action REQUEST。先落盘、后回 RESULT：
// RESULT 成功意味着平台侧已持久化（PR #60 Review 第 2 条口径），且
// 持久化的是**完整正文**（body 全文 + sha256），不只是预览。
// 去重键 = payload.input.idempotency_key；同键重投先校验 payload
// 一致（正文 hash、message_id、action 名全等），一致才返回同一
// message_id 且不重复落记录（attempts 计数除外）；同键不同 payload
// 是冲突，返回错误，不静默成功、不覆盖原记录。落盘失败时内存写入
// 回滚（transact），RESULT 返回失败，Core 重试会重新走完整落库。
// 正文分类（普通回复/提问/中间进展/最终成果）协议层无法可靠区分
// —— 一律记为 unclassified，不靠文本猜测。
function handleAction(request) {
  const payload = request.payload ?? {};
  const name = payload.name;
  const input = payload.input ?? {};
  if (name !== 'message.reply' && name !== 'message.send') {
    return { error: `unsupported action: ${name}` };
  }
  const key = input.idempotency_key || null;
  const dedupeKey = key ?? `no-key:${request.id}`;
  const bodyText = input.content?.text ?? input.text ?? '';
  const bodySha256 = sha(bodyText);
  const messageId = input.message_id ?? null;
  const existing = state.deliveries[dedupeKey];
  if (existing) {
    if (existing.bodySha256 !== bodySha256 || existing.messageId !== messageId || existing.action !== name) {
      log('ERROR idempotency payload conflict for key:', dedupeKey);
      return {
        error: `idempotency conflict: key ${dedupeKey} was already delivered with a different payload; original record kept, conflicting delivery rejected`,
      };
    }
    transact(() => {
      existing.attempts += 1;
      existing.lastAttemptAt = Date.now();
    });
    log('duplicate action delivery, returning stored result:', dedupeKey);
    return { result: { message_id: existing.resultMessageId } };
  }
  const record = {
    idempotencyKey: key,
    action: name,
    messageId,
    body: bodyText,
    bodySha256,
    classification: 'unclassified',
    classificationNote: '协议 payload 无区分普通回复/提问/中间进展/最终成果的结构化字段，未做文本猜测',
    receivedAt: Date.now(),
    attempts: 1,
    lastAttemptAt: Date.now(),
    resultMessageId: `dep:${sha(dedupeKey).slice(0, 16)}`,
  };
  transact(() => { state.deliveries[dedupeKey] = record; }); // 先持久化（失败回滚并抛错）
  log('delivery persisted:', dedupeKey, 'message_id=', record.messageId);
  return { result: { message_id: record.resultMessageId } }; // 后确认
}

// ------------------------------------------------------------------ 生命周期
function manifest() {
  return {
    protocol_version: PROTOCOL_VERSION,
    name: NAME,
    version: CONNECTOR_VERSION,
    capabilities: ['events', 'actions'],
    actions: {
      // 本侧按 idempotency_key 做接收去重，故可如实声明 idempotent: true：
      // Core 对 UNCERTAIN 投递以同键重试时，本侧返回同一结果不重复落库。
      'message.reply': { content: ['markdown'], idempotent: true },
      'message.send': { content: ['markdown'], idempotent: true },
    },
    queries: ['message.media'],
    auth_schema: { type: 'object', additionalProperties: false },
    config_schema: { type: 'object', additionalProperties: false },
  };
}

function resultFrame(requestId, result = {}, error = null) {
  return {
    protocol_version: PROTOCOL_VERSION,
    type: 'RESULT',
    request_id: requestId,
    ok: error === null,
    ...(error === null ? { result } : { error: String(error).slice(0, 4_000) }),
  };
}

createInterface({ input: process.stdin }).on('line', (line) => {
  let request;
  try { request = JSON.parse(line); } catch { log('WARN non-JSON line ignored'); return; }
  if (request?.type !== 'REQUEST' || typeof request.operation !== 'string') {
    log('WARN non-REQUEST frame ignored');
    return;
  }
  try {
    switch (request.operation) {
      case 'spec':
        write(resultFrame(request.id, { manifest: manifest() }));
        break;
      case 'check':
        // dep 不是 IM：没有 bot 身份（不报 self）；owner 为平台空间主人，
        // target 是 message.send 能直达的句柄（本 connector 自定义语义）。
        write(resultFrame(request.id, {
          owner: { id: 'dep:space-owner', target: { message_id: 'dep:space-owner' } },
        }));
        break;
      case 'start':
        started = true; paused = false;
        write(resultFrame(request.id, {}));
        drainQueue();
        break;
      case 'pause':
        paused = true; // 停事件 intake，动作仍可用（协议语义）
        write(resultFrame(request.id, {}));
        break;
      case 'stop':
        write(resultFrame(request.id, {}));
        setImmediate(() => process.exit(0));
        break;
      case 'action': {
        if (request.payload?.name === 'message.media') {
          const { message_id: messageId, key: requestedId } = request.payload.input ?? {};
          if (typeof messageId === 'string' && chatAttachmentMessageId.test(messageId)) {
            const envelope = state.events[chatEventIdFor(messageId)]?.envelope;
            const refs = envelope?.content?.attachments;
            const ref = refs?.length === 1 ? refs[0] : null;
            if (envelope?.message?.id !== messageId || envelope?.instance !== NAME ||
                envelope?.conversation?.type !== 'p2p' || !ref || ref.type !== 'file' ||
                typeof requestedId !== 'string' || !chatAttachmentCapability.test(requestedId) ||
                requestedId !== ref.id || !chatAttachmentStorageKey.test(ref.storage_key ?? '')) {
              write(resultFrame(request.id, {}, 'Attachment unavailable'));
            } else {
              // The lookup key is a per-message capability, not the upload ID or a content digest.
              try {
                const item = verifiedAttachment(STATE_DIR, ref.storage_key, { ...ref, id:ref.sha256 });
                write(resultFrame(request.id, { media: [item] }));
              } catch {
                write(resultFrame(request.id, {}, 'Attachment unavailable'));
              }
            }
            break;
          }
          const key = typeof messageId === 'string' && messageId.endsWith(':a1') ? messageId.slice(0, -3) : '';
          const envelope = workOrderKeyPattern.test(key) && state.events['dep-task-' + key + '-a1']?.envelope;
          const ref = envelope?.message?.id === messageId && envelope.content.attachments?.[0];
          if (!ref || (requestedId !== undefined && requestedId !== ref.id)) {
            write(resultFrame(request.id, {}, 'Attachment unavailable'));
          } else {
            write(resultFrame(request.id, { media: [verifiedAttachment(STATE_DIR, key, ref)] }));
          }
          break;
        }
        const outcome = handleAction(request);
        write(outcome.error
          ? resultFrame(request.id, {}, outcome.error)
          : resultFrame(request.id, outcome.result));
        break;
      }
      default:
        write(resultFrame(request.id, {}, `unsupported operation: ${request.operation}`));
    }
  } catch (error) {
    log('ERROR handling', request.operation, error.message);
    write(resultFrame(request.id, {}, error.message));
  }
});

log(`dep connector ${CONNECTOR_VERSION} up; instance=${NAME} state=${STATE_DIR}`);
