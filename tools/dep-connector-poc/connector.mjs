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
// - Core 经 outbox 回传的 action（message.reply）落本地状态文件后
//   才回 RESULT 成功（先持久化后确认）；
// - 接收去重按 Core 给的 idempotency_key；(instance, id) 入站去重
//   是 Core 的职责，本侧只保证事件 id 确定性、重发复用同一信封。
//
// 环境：
//   PERSONAL_AGENT_CONNECTOR_CONFIG  Core 注入的 JSON（channel/instance/
//     dataDir/tempDir/projectDir…）；external connector 的 id 在 instance 字段。
//   DEP_STATE_DIR     状态目录（默认 <dataDir>/dep-state 或 ./.dep-state）
//   DEP_POLL_MS       待发队列轮询间隔（默认 200）
//   DEP_REEMIT_MS     未确认事件的同 id 重发间隔（默认 10000；0=关闭）
//   DEP_ACTIVITY_URL  可选：daemon 观测面基址（如 http://127.0.0.1:PORT），
//     设置后轮询 /api/activity 做观测确认（口径见 correlate.mjs）。

import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { correlate } from './correlate.mjs';

const PROTOCOL_VERSION = '0.2';
const CONNECTOR_VERSION = 'dep-poc/0.1.0';

const rawConfig = JSON.parse(process.env.PERSONAL_AGENT_CONNECTOR_CONFIG ?? '{}');
const NAME = process.env.DEP_CONNECTOR_NAME || rawConfig.instance || rawConfig.channel || 'dep';
const STATE_DIR = process.env.DEP_STATE_DIR
  || (rawConfig.dataDir ? path.join(rawConfig.dataDir, 'dep-state') : path.resolve('.dep-state'));
const POLL_MS = Number(process.env.DEP_POLL_MS || 200);
const REEMIT_MS = process.env.DEP_REEMIT_MS === undefined ? 10_000 : Number(process.env.DEP_REEMIT_MS);
const ACTIVITY_URL = process.env.DEP_ACTIVITY_URL || null;

fs.mkdirSync(STATE_DIR, { recursive: true });
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const QUEUE_FILE = path.join(STATE_DIR, 'queue.json');

const log = (...args) => process.stderr.write(`[dep] ${args.join(' ')}\n`);
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const sha = (text) => createHash('sha256').update(String(text)).digest('hex');

// ---------------------------------------------------------------- 状态存储
function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* 首次运行 */ }
  return { events: {}, deliveries: {}, boundSeqs: {}, notes: [], activityCursor: 0 };
}
const state = loadState();
function saveState() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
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
// queue.json 是 submit.mjs（生产形态下是平台后端）写入的待发事件信封数组。
// 合并规则：新 id 入册为 queued；同 id 同内容忽略；同 id 不同内容保留
// 原信封并告警（id 标识一次发生，内容不得中途变更）。
function mergeQueue() {
  let queue = [];
  try { queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')); } catch { return; }
  if (!Array.isArray(queue) || queue.length === 0) return;
  let changed = false;
  for (const envelope of queue) {
    const existing = state.events[envelope.id];
    if (!existing) {
      state.events[envelope.id] = {
        envelope, confirmation: 'unconfirmed', inboundSeq: null, taskId: null,
        binding: null, emittedAt: null, emitCount: 0, lastEmittedAt: null,
      };
      changed = true;
      log('queued', envelope.id);
    } else if (sha(JSON.stringify(existing.envelope)) !== sha(JSON.stringify(envelope))) {
      log('WARN queue id conflict, keeping original envelope:', envelope.id);
    }
  }
  if (changed) saveState();
  fs.writeFileSync(QUEUE_FILE, '[]');
}

// ---------------------------------------------------------------- 事件发出
let started = false;
let paused = false;
function emitRecord(rec) {
  write(rec.envelope);
  const now = Date.now();
  rec.emittedAt = rec.emittedAt ?? now;
  rec.lastEmittedAt = now;
  rec.emitCount += 1;
  saveState();
  log('emitted', rec.envelope.id, `attempt#${rec.emitCount}`);
}
function drainQueue() {
  if (!started || paused) return;
  mergeQueue();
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
async function pollActivity() {
  if (!ACTIVITY_URL) return;
  try {
    const url = `${ACTIVITY_URL.replace(/\/$/, '')}/api/activity?after=${state.activityCursor}&limit=100`;
    const response = await fetch(url);
    if (!response.ok) { log('activity poll http', response.status); return; }
    const feed = await response.json();
    const activities = Array.isArray(feed.activities) ? feed.activities : [];
    if (activities.length === 0) return;
    correlate(state, activities);
    const maxId = Math.max(...activities.map((a) => a.id ?? 0));
    if (maxId > state.activityCursor) state.activityCursor = maxId;
    saveState();
  } catch (error) {
    log('activity poll failed:', error.message);
  }
}
if (ACTIVITY_URL) setInterval(pollActivity, 2_000).unref();

// ---------------------------------------------------------------- 入站动作
// Core 经 outbox 发来的 action REQUEST。先落盘、后回 RESULT：
// RESULT 成功意味着平台侧已持久化（PR #60 Review 第 2 条口径）。
// 去重键 = payload.input.idempotency_key；同键重投返回同一 message_id，
// 不重复落记录（attempts 计数除外）。正文分类（普通回复/提问/中间进展/
// 最终成果）协议层无法可靠区分 —— 一律记为 unclassified，不靠文本猜测。
function handleAction(request) {
  const payload = request.payload ?? {};
  const name = payload.name;
  const input = payload.input ?? {};
  if (name !== 'message.reply' && name !== 'message.send') {
    return { error: `unsupported action: ${name}` };
  }
  const key = input.idempotency_key || null;
  const dedupeKey = key ?? `no-key:${request.id}`;
  const existing = state.deliveries[dedupeKey];
  if (existing) {
    existing.attempts += 1;
    existing.lastAttemptAt = Date.now();
    saveState();
    log('duplicate action delivery, returning stored result:', dedupeKey);
    return { result: { message_id: existing.resultMessageId } };
  }
  const bodyText = input.content?.text ?? input.text ?? '';
  const record = {
    idempotencyKey: key,
    action: name,
    messageId: input.message_id ?? null,
    bodySha256: sha(bodyText),
    bodyPreview: bodyText.slice(0, 200),
    classification: 'unclassified',
    classificationNote: '协议 payload 无区分普通回复/提问/中间进展/最终成果的结构化字段，未做文本猜测',
    receivedAt: Date.now(),
    attempts: 1,
    lastAttemptAt: Date.now(),
    resultMessageId: `dep:${sha(dedupeKey).slice(0, 16)}`,
  };
  state.deliveries[dedupeKey] = record;
  saveState(); // 先持久化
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
    queries: [],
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
