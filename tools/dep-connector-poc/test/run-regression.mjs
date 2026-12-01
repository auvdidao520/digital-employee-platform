#!/usr/bin/env node
// run-regression.mjs — dep connector 的 fake 协议回归（Issue #69）
//
// 对端是 test/fake-daemon.mjs 的本地 fake Core，只验证**协议层**行为：
// 生命周期、EVENT 信封、(instance,id) 去重口径、回传落盘与同键重试、
// 重启恢复、activity 关联口径（correlate 纯函数）。
// 它**不证明**真实 SuperAgent 实例的任何行为（Router 是否建单、worker
// 是否执行都不是协议层能保证的）——真实联调见 ../real-instance-checklist.md。
//
// 用法：node test/run-regression.mjs [--write-samples]
// 退出码：0 全部通过；1 有失败。结构化日志写入 ../samples/S*.jsonl。

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FakeDaemon } from './fake-daemon.mjs';
import { correlate, expectedSourceRef } from '../correlate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const POC = path.join(HERE, '..');
const SAMPLES = path.join(POC, 'samples');
const WRITE_SAMPLES = process.argv.includes('--write-samples');
fs.mkdirSync(SAMPLES, { recursive: true });

const records = [];
let failures = 0;
function check(scenario, step, ok, detail = '') {
  records.push({ scenario, step, ok: Boolean(ok), detail: String(detail) });
  if (!ok) { failures += 1; process.stderr.write(`FAIL ${scenario} ${step}: ${detail}\n`); }
}
function sample(scenario, name, data) {
  if (!WRITE_SAMPLES) return;
  const file = path.join(SAMPLES, `${scenario}.jsonl`);
  fs.appendFileSync(file, `${JSON.stringify({ sample: name, ...data })}\n`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function tempState() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dep-poc-')); }
function submit(stateDir, args) {
  return execFileSync(process.execPath, [path.join(POC, 'submit.mjs'), '--state', stateDir, ...args],
    { encoding: 'utf8' });
}
function readState(stateDir) {
  return JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'));
}
async function boot(stateDir, env = {}) {
  const daemon = new FakeDaemon({ stateDir, env: { DEP_REEMIT_MS: '0', ...env } }).start();
  await daemon.request('spec');
  await daemon.request('check');
  await daemon.request('start');
  return daemon;
}

// ---------------------------------------------------------------- S1 生命周期
async function s1() {
  const S = 'S1-lifecycle';
  const dir = tempState();
  const daemon = new FakeDaemon({ stateDir: dir, env: { DEP_REEMIT_MS: '0' } }).start();
  const spec = await daemon.request('spec');
  const manifest = spec.result?.manifest ?? {};
  check(S, 'spec ok', spec.ok === true);
  check(S, 'manifest name=dep', manifest.name === 'dep', manifest.name);
  check(S, 'protocol 0.2', manifest.protocol_version === '0.2');
  check(S, 'capabilities events+actions',
    manifest.capabilities?.includes('events') && manifest.capabilities?.includes('actions'));
  check(S, 'message.reply markdown + idempotent',
    manifest.actions?.['message.reply']?.content?.includes('markdown')
    && manifest.actions?.['message.reply']?.idempotent === true);
  const checkRes = await daemon.request('check');
  check(S, 'check reports owner', Boolean(checkRes.result?.owner?.id), JSON.stringify(checkRes.result));
  const start = await daemon.request('start');
  check(S, 'start ok', start.ok === true);
  const exit = await daemon.stop();
  check(S, 'stop exits 0', exit.code === 0, JSON.stringify(exit));
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
  sample(S, 'manifest', { manifest });
}

// ------------------------------------------------------- S2 普通任务与回传
async function s2() {
  const S = 'S2-task-and-reply';
  const dir = tempState();
  const daemon = await boot(dir);
  submit(dir, ['--task', '1001', '--attempt', '1', '--title', '给登录页加记住我', '--text', 'SYNTHETIC TASK BODY']);
  const event = await daemon.waitForEvent((frame) => frame.id === 'dep-task-1001-a1');
  check(S, 'event id deterministic', event.id === 'dep-task-1001-a1');
  check(S, 'event identity', event.connector === 'dep' && event.instance === 'dep');
  check(S, 'event kind', event.kind === 'platform_task.submitted', event.kind);
  check(S, 'subject', event.subject?.type === 'platform_task' && event.subject?.id === '1001');
  check(S, 'reply_route', event.reply_route?.action === 'message.reply'
    && event.reply_route?.input?.message_id === '1001:a1', JSON.stringify(event.reply_route));
  sample(S, 'event-envelope', { event });
  const { result, idempotencyKey } = await daemon.injectAction({
    messageId: '1001:a1', text: 'SYNTHETIC RESULT BODY', idempotencyKey: 'ld_fake_s2',
  });
  check(S, 'action RESULT ok', result.ok === true, JSON.stringify(result));
  check(S, 'result message_id dep:*', /^dep:[0-9a-f]{16}$/.test(result.result?.message_id ?? ''), result.result?.message_id);
  const state = readState(dir);
  const delivery = state.deliveries[idempotencyKey];
  check(S, 'delivery persisted before RESULT (state file has record)', Boolean(delivery));
  check(S, 'delivery keeps message_id + classification unclassified',
    delivery?.messageId === '1001:a1' && delivery?.classification === 'unclassified');
  check(S, 'delivery persists FULL body, not a preview',
    delivery?.body === 'SYNTHETIC RESULT BODY'
    && delivery?.bodySha256 === createHash('sha256').update('SYNTHETIC RESULT BODY').digest('hex'),
    delivery?.body?.slice(0, 60));
  sample(S, 'delivery-record', { delivery });
  const exit = await daemon.stop();
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
  check(S, 'stop exits 0', exit.code === 0);
}

// ------------------------------------------------- S3 追问与同 subject 答复
async function s3() {
  const S = 'S3-followup';
  const dir = tempState();
  const daemon = await boot(dir);
  submit(dir, ['--task', '2001', '--attempt', '1', '--title', '改上次那个文件', '--text', 'SYNTHETIC AMBIGUOUS TASK']);
  await daemon.waitForEvent((frame) => frame.id === 'dep-task-2001-a1');
  // worker 提问经同一回传通道到达（正文即问题，关联键同普通回传）
  const question = await daemon.injectAction({
    messageId: '2001:a1', text: 'SYNTHETIC QUESTION: 哪个文件？', idempotencyKey: 'ld_fake_s3_q',
  });
  check(S, 'question delivery accepted', question.result.ok === true);
  submit(dir, ['--task', '2001', '--followup', '1', '--title', '答复追问', '--text', 'SYNTHETIC ANSWER']);
  const followup = await daemon.waitForEvent((frame) => frame.id === 'dep-task-2001-q1');
  check(S, 'followup new event id', followup.id === 'dep-task-2001-q1');
  check(S, 'followup same subject', followup.subject?.type === 'platform_task' && followup.subject?.id === '2001');
  check(S, 'followup kind', followup.kind === 'platform_task.followup', followup.kind);
  check(S, 'followup reply_route', followup.reply_route?.input?.message_id === '2001:q1');
  sample(S, 'followup-event', { event: followup });
  const final = await daemon.injectAction({
    messageId: '2001:q1', text: 'SYNTHETIC FINAL AFTER ANSWER', idempotencyKey: 'ld_fake_s3_f',
  });
  check(S, 'final delivery accepted', final.result.ok === true);
  const state = readState(dir);
  check(S, 'both deliveries recorded', Boolean(state.deliveries.ld_fake_s3_q && state.deliveries.ld_fake_s3_f));
  await daemon.stop();
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
}

// ------------------------------------------- S4 中间报告与最终成果不互相覆盖
async function s4() {
  const S = 'S4-progress-and-final';
  const dir = tempState();
  const daemon = await boot(dir);
  submit(dir, ['--task', '3001', '--attempt', '1', '--title', '长任务', '--text', 'SYNTHETIC LONG TASK']);
  await daemon.waitForEvent((frame) => frame.id === 'dep-task-3001-a1');
  await daemon.injectAction({ messageId: '3001:a1', text: 'SYNTHETIC PROGRESS 1/2', idempotencyKey: 'ld_fake_s4_p' });
  await daemon.injectAction({ messageId: '3001:a1', text: 'SYNTHETIC FINAL', idempotencyKey: 'ld_fake_s4_f' });
  const state = readState(dir);
  const entries = Object.values(state.deliveries);
  check(S, 'progress and final are separate records', entries.length === 2, `count=${entries.length}`);
  check(S, 'neither record classifies itself',
    entries.every((item) => item.classification === 'unclassified'),
    '协议 payload 无结构化区分字段，connector 不靠文本猜测哪条是最终成果');
  sample(S, 'deliveries', { deliveries: entries });
  await daemon.stop();
}

// ------------------------------------------------------- S5 同号重复 EVENT
async function s5() {
  const S = 'S5-duplicate-event';
  const dir = tempState();
  const daemon = await boot(dir, { DEP_REEMIT_MS: '300' });
  submit(dir, ['--task', '4001', '--attempt', '1', '--title', '重复投递验证', '--text', 'SYNTHETIC DUP TASK']);
  await daemon.waitForEvent((frame) => frame.id === 'dep-task-4001-a1');
  await sleep(950); // 等至少两次同 id 重发
  const sameId = daemon.events.filter((frame) => frame.id === 'dep-task-4001-a1');
  check(S, 'same envelope re-emitted with same id', sameId.length >= 2, `emissions=${sameId.length}`);
  check(S, 're-emissions are byte-identical envelopes',
    sameId.every((frame) => JSON.stringify(frame) === JSON.stringify(sameId[0])));
  check(S, 'fake ledger dedupes (one seq)', daemon.ledger.size === 1, `ledger=${daemon.ledger.size}`);
  const duplicates = daemon.activities.filter((a) => a.kind === 'message.duplicate');
  check(S, 'duplicate activities synthesized', duplicates.length >= 1, `count=${duplicates.length}`);
  check(S, 'duplicate carries no inboundSeq (source-accurate)',
    duplicates.every((a) => a.inboundSeq === null && a.metadata?.reason === 'deduplicated'));
  // correlate 口径：duplicate 绝不推进确认；received 才绑定 seq。
  const mirror = {
    events: {
      'dep-task-4001-a1': {
        envelope: sameId[0], confirmation: 'unconfirmed', inboundSeq: null, taskId: null, binding: null, emittedAt: 1,
      },
    },
    boundSeqs: {}, notes: [],
  };
  const { notes } = correlate(mirror, daemon.activities);
  check(S, 'correlate binds seq from received only',
    mirror.events['dep-task-4001-a1'].confirmation === 'received-inferred'
    && mirror.events['dep-task-4001-a1'].inboundSeq === 1,
    JSON.stringify(mirror.events['dep-task-4001-a1']));
  check(S, 'correlate notes duplicate as unattributable',
    notes.some((note) => note.kind === 'duplicate-unattributable'));
  sample(S, 'activities', { activities: daemon.activities });
  await daemon.stop();
}

// ------------------------------------------------------- S6 回传同键重试
async function s6() {
  const S = 'S6-delivery-retry';
  const dir = tempState();
  const daemon = await boot(dir);
  const first = await daemon.injectAction({ messageId: '5001:a1', text: 'SYNTHETIC BODY', idempotencyKey: 'ld_fake_s6' });
  const second = await daemon.injectAction({ messageId: '5001:a1', text: 'SYNTHETIC BODY', idempotencyKey: 'ld_fake_s6' });
  check(S, 'both RESULT ok', first.result.ok && second.result.ok);
  check(S, 'retry returns same message_id',
    first.result.result?.message_id === second.result.result?.message_id,
    `${first.result.result?.message_id} vs ${second.result.result?.message_id}`);
  const state = readState(dir);
  const records = Object.values(state.deliveries);
  check(S, 'one persisted record, attempts=2',
    records.length === 1 && records[0].attempts === 2, JSON.stringify(records));
  await daemon.stop();
}

// ------------------------------------------------------------- S7 重启恢复
async function s7() {
  const S = 'S7-restart-recovery';
  const dir = tempState();
  let daemon = await boot(dir);
  submit(dir, ['--task', '6001', '--attempt', '1', '--title', '重启前任务', '--text', 'SYNTHETIC PRE-RESTART']);
  await daemon.waitForEvent((frame) => frame.id === 'dep-task-6001-a1');
  await daemon.injectAction({ messageId: '6001:a1', text: 'SYNTHETIC PRE-RESTART RESULT', idempotencyKey: 'ld_fake_s7' });
  const exit1 = await daemon.stop();
  check(S, 'first run stops cleanly', exit1.code === 0);
  submit(dir, ['--task', '6002', '--attempt', '1', '--title', '停机期间入队', '--text', 'SYNTHETIC QUEUED-WHILE-DOWN']);
  daemon = await boot(dir);
  const queued = await daemon.waitForEvent((frame) => frame.id === 'dep-task-6002-a1');
  check(S, 'event queued while down is emitted after restart', Boolean(queued));
  await sleep(500);
  check(S, 'already-emitted event is NOT re-emitted after restart (cursor/state intact)',
    !daemon.events.some((frame) => frame.id === 'dep-task-6001-a1'),
    `events after restart: ${daemon.events.map((f) => f.id).join(',')}`);
  const retry = await daemon.injectAction({ messageId: '6001:a1', text: 'SYNTHETIC PRE-RESTART RESULT', idempotencyKey: 'ld_fake_s7' });
  const state = readState(dir);
  check(S, 'delivery dedupe survives restart',
    retry.result.ok === true && Object.values(state.deliveries).length === 1
    && Object.values(state.deliveries)[0].attempts === 2);
  await daemon.stop();
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
}

// ------------------------------------------------------------- S8 pause 语义
async function s8() {
  const S = 'S8-pause';
  const dir = tempState();
  const daemon = await boot(dir);
  const pause = await daemon.request('pause');
  check(S, 'pause ok', pause.ok === true);
  submit(dir, ['--task', '7001', '--attempt', '1', '--title', '暂停期间任务', '--text', 'SYNTHETIC PAUSED']);
  await sleep(600);
  check(S, 'no event intake while paused', daemon.events.length === 0, `events=${daemon.events.length}`);
  const action = await daemon.injectAction({ messageId: '7001:a1', text: 'SYNTHETIC DURING PAUSE', idempotencyKey: 'ld_fake_s8' });
  check(S, 'actions still available while paused', action.result.ok === true);
  const exit = await daemon.stop();
  check(S, 'stop exits 0', exit.code === 0);
}

// ------------------------------------------- S9 activity 关联口径（纯函数）
function s9() {
  const S = 'S9-correlation';
  const mkEvent = (id, subjectId, emittedAt) => ({
    envelope: { id, instance: 'dep', subject: { type: 'platform_task', id: subjectId } },
    confirmation: 'unconfirmed', inboundSeq: null, taskId: null, binding: null, emittedAt,
  });
  const received = (id, seq, subjectId) => ({
    id, kind: 'connector.event_received', inboundSeq: seq,
    sourceRef: expectedSourceRef('dep', { type: 'platform_task', id: subjectId }), metadata: { source: 'dep', eventKind: 'platform_task.submitted' },
  });
  // (a) 完整链：received + task.created 同 seq → created-observed，工单号取自 summary
  {
    const state = { events: { e1: mkEvent('e1', 'A', 1) }, boundSeqs: {}, notes: [] };
    correlate(state, [received(1, 7, 'A'), { id: 2, kind: 'task.created', inboundSeq: 7, summary: 't3 标题', metadata: {} }]);
    check(S, '(a) created-observed with taskId from summary',
      state.events.e1.confirmation === 'created-observed' && state.events.e1.taskId === 't3',
      JSON.stringify(state.events.e1));
  }
  // (b) 只有 duplicate：不确认
  {
    const state = { events: { e1: mkEvent('e1', 'A', 1) }, boundSeqs: {}, notes: [] };
    const { notes } = correlate(state, [{ id: 1, kind: 'message.duplicate', inboundSeq: null, metadata: { reason: 'deduplicated' } }]);
    check(S, '(b) duplicate alone never confirms',
      state.events.e1.confirmation === 'unconfirmed' && notes.some((n) => n.kind === 'duplicate-unattributable'));
  }
  // (c) 同 subject 两事件并存：顺序不能证明对应关系 —— 不绑定，
  // 两者保持未确认、seq 不被占用（PR #73 CR 歧义口径）
  {
    const state = { events: { e1: mkEvent('e1', 'A', 1), e2: mkEvent('e2', 'A', 2) }, boundSeqs: {}, notes: [] };
    correlate(state, [received(1, 8, 'A'), received(2, 9, 'A'),
      { id: 3, kind: 'task.created', inboundSeq: 9, summary: 't4 标题', metadata: {} }]);
    check(S, '(c) ambiguous peers stay unconfirmed, no seq bound',
      state.events.e1.confirmation === 'unconfirmed' && state.events.e2.confirmation === 'unconfirmed'
      && state.events.e1.inboundSeq === null && state.events.e2.inboundSeq === null
      && Object.keys(state.boundSeqs).length === 0,
      JSON.stringify({ e1: state.events.e1, e2: state.events.e2, boundSeqs: state.boundSeqs }));
    check(S, '(c) ambiguity note recorded', state.notes.some((n) => n.kind === 'binding-ambiguous-peers'));
    check(S, '(c) task.created on unbound seq noted, not attached',
      state.notes.some((n) => n.kind === 'created-unbound')
      && state.events.e1.taskId === null && state.events.e2.taskId === null);
  }
  // (d) sourceRef 不匹配：不绑定
  {
    const state = { events: { e1: mkEvent('e1', 'A', 1) }, boundSeqs: {}, notes: [] };
    const { notes } = correlate(state, [received(1, 5, 'OTHER')]);
    check(S, '(d) foreign sourceRef does not bind',
      state.events.e1.confirmation === 'unconfirmed' && notes.some((n) => n.kind === 'received-unmatched'));
  }
  sample(S, 'verdicts', {
    directEventToSeqRecord: 'none on public surfaces (see FINDINGS.md)',
    bindingRule: 'sourceRef match with a UNIQUE pending candidate (inference, labelled received-inferred); multiple pending peers stay unconfirmed',
  });
}

// ------------------------------------------------------------- S10 健壮性
async function s10() {
  const S = 'S10-robustness';
  const dir = tempState();
  const daemon = new FakeDaemon({ stateDir: dir, env: { DEP_REEMIT_MS: '0' } }).start();
  daemon.child.stdin.write('this is not json\n');
  daemon.child.stdin.write(`${JSON.stringify({ protocol_version: '0.2', type: 'RESULT', request_id: 'x', ok: true })}\n`);
  const spec = await daemon.request('spec');
  check(S, 'survives garbage lines, spec still answers', spec.ok === true);
  const badAction = await daemon.request('action', { name: 'calendar.create', input: {} });
  check(S, 'unknown action returns RESULT ok=false', badAction.ok === false, JSON.stringify(badAction));
  const badOp = await daemon.request('teleport');
  check(S, 'unknown operation returns RESULT ok=false', badOp.ok === false);
  await daemon.stop();
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
}

// ------------------------------- S11 回传完整正文、同键冲突、落盘故障注入
async function s11() {
  const S = 'S11-delivery-durability';
  const dir = tempState();
  const daemon = await boot(dir);
  // 完整正文：远超 200 字符预览长度，结尾带标记，证明不是截断预览
  const longBody = `SYNTHETIC LONG BODY ${'x'.repeat(4000)} END-MARKER`;
  const first = await daemon.injectAction({ messageId: '8001:a1', text: longBody, idempotencyKey: 'ld_fake_s11' });
  check(S, 'long body RESULT ok', first.result.ok === true, JSON.stringify(first.result));
  let state = readState(dir);
  let delivery = state.deliveries.ld_fake_s11;
  check(S, 'full body persisted verbatim (>200 chars, end marker intact)',
    delivery?.body === longBody && delivery.body.endsWith('END-MARKER'), `len=${delivery?.body?.length}`);
  check(S, 'body sha matches full body',
    delivery?.bodySha256 === createHash('sha256').update(longBody).digest('hex'));
  // 同键不同 payload：冲突报错，原记录不被覆盖、不静默成功
  const conflict = await daemon.injectAction({ messageId: '8001:a1', text: 'SYNTHETIC DIFFERENT BODY', idempotencyKey: 'ld_fake_s11' });
  check(S, 'same key + different payload rejected', conflict.result.ok === false
    && /conflict/i.test(conflict.result.error ?? ''), JSON.stringify(conflict.result));
  state = readState(dir);
  delivery = state.deliveries.ld_fake_s11;
  check(S, 'original record untouched by conflict (body + attempts)',
    delivery?.body === longBody && delivery?.attempts === 1, JSON.stringify({ attempts: delivery?.attempts }));
  // 同键同 payload 仍是正常重试
  const retry = await daemon.injectAction({ messageId: '8001:a1', text: longBody, idempotencyKey: 'ld_fake_s11' });
  check(S, 'same key + same payload still returns stored result',
    retry.result.ok === true && retry.result.result?.message_id === first.result.result?.message_id);
  // 故障注入：让 saveState 的 tmp 写路径不可用（state.json.tmp 被占为目录，
  // writeFileSync 必失败且与运行用户权限无关），验证 RESULT 失败 +
  // 内存回滚：故障清除后同键重试走完整落库、只落一条、attempts=1。
  fs.mkdirSync(path.join(dir, 'state.json.tmp'));
  const failed = await daemon.injectAction({ messageId: '8002:a1', text: 'SYNTHETIC FAULT-INJECTED', idempotencyKey: 'ld_fake_s11_fault' });
  check(S, 'persistence failure returns RESULT ok=false', failed.result.ok === false, JSON.stringify(failed.result));
  state = readState(dir);
  check(S, 'failed delivery not on disk', !state.deliveries.ld_fake_s11_fault);
  fs.rmdirSync(path.join(dir, 'state.json.tmp'));
  const recovered = await daemon.injectAction({ messageId: '8002:a1', text: 'SYNTHETIC FAULT-INJECTED', idempotencyKey: 'ld_fake_s11_fault' });
  check(S, 'retry after failure succeeds', recovered.result.ok === true, JSON.stringify(recovered.result));
  state = readState(dir);
  const faultRecords = Object.values(state.deliveries).filter((d) => d.idempotencyKey === 'ld_fake_s11_fault');
  check(S, 'exactly one record after retry, attempts=1 (memory was rolled back)',
    faultRecords.length === 1 && faultRecords[0].attempts === 1 && faultRecords[0].body === 'SYNTHETIC FAULT-INJECTED',
    JSON.stringify(faultRecords));
  await daemon.stop();
  check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
}

// ------------------------------- S12 队列并发不丢事件、状态损坏 fail closed
function submitAsync(stateDir, args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(POC, 'submit.mjs'), '--state', stateDir, ...args],
      { encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}
function spawnConnector(stateDir) {
  const config = { channel: 'dep', instance: 'dep', dataDir: stateDir, tempDir: stateDir, projectDir: stateDir };
  const child = spawn(process.execPath, [path.join(POC, 'connector.mjs')], {
    env: {
      ...process.env,
      PERSONAL_AGENT_CONNECTOR_CONFIG: JSON.stringify(config),
      DEP_STATE_DIR: stateDir, DEP_ACTIVITY_URL: '', DEP_REEMIT_MS: '0',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { child, exited, stderr: () => stderr };
}
async function s12() {
  const S = 'S12-queue-and-state-safety';
  const dir = tempState();
  const daemon = await boot(dir);
  // 并发提交：12 个不同任务 + 4 个同 id 重复提交同时进行
  const jobs = [];
  for (let i = 0; i < 12; i += 1) {
    jobs.push(submitAsync(dir, ['--task', String(12001 + i), '--attempt', '1', '--title', `并发 ${i}`, '--text', 'SYNTHETIC CONCURRENT']));
  }
  for (let i = 0; i < 4; i += 1) {
    jobs.push(submitAsync(dir, ['--task', '12999', '--attempt', '1', '--title', '同 id 并发', '--text', 'SYNTHETIC SAME-ID']));
  }
  await Promise.all(jobs);
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const ids = new Set(daemon.events.map((f) => f.id));
    if (ids.size >= 13) break;
    await sleep(100);
  }
  const emittedIds = new Set(daemon.events.map((f) => f.id));
  check(S, 'all 12 distinct concurrent submissions emitted (none lost)', emittedIds.size >= 12
    && Array.from({ length: 12 }, (_, i) => `dep-task-${12001 + i}-a1`).every((id) => emittedIds.has(id)),
    `emitted=${emittedIds.size}`);
  check(S, 'same-id concurrent submissions emit exactly one event',
    daemon.events.filter((f) => f.id === 'dep-task-12999-a1').length === 1,
    `count=${daemon.events.filter((f) => f.id === 'dep-task-12999-a1').length}`);
  const state = readState(dir);
  check(S, 'state holds all 13 events', Object.keys(state.events).length === 13,
    `events=${Object.keys(state.events).length}`);
  // 损坏的队列文件被隔离，不阻塞其余事件
  fs.writeFileSync(path.join(dir, 'queue', 'broken.json'), 'this is not an envelope');
  submit(dir, ['--task', '12100', '--attempt', '1', '--title', '坏文件之后', '--text', 'SYNTHETIC AFTER-BROKEN']);
  const afterBroken = await daemon.waitForEvent((frame) => frame.id === 'dep-task-12100-a1');
  check(S, 'valid event still flows after corrupt queue file', Boolean(afterBroken));
  check(S, 'corrupt queue file quarantined as .invalid',
    fs.existsSync(path.join(dir, 'queue', 'broken.json.invalid')));
  await daemon.stop();
  const legacyDir = tempState();
  const legacyEvent = { ...state.events['dep-task-12999-a1'].envelope, id: 'legacy-recovered-event' };
  fs.writeFileSync(path.join(legacyDir, 'queue.json.processing-previous'), JSON.stringify([legacyEvent]));
  const recoveredDaemon = await boot(legacyDir);
  try {
    await recoveredDaemon.waitForEvent(frame => frame.id === legacyEvent.id);
    check(S, 'legacy claimed queue survives connector restart', Boolean(readState(legacyDir).events[legacyEvent.id]));
    check(S, 'legacy claimed file removed only after state commit',
      !fs.existsSync(path.join(legacyDir, 'queue.json.processing-previous')));
  } finally { await recoveredDaemon.stop(); }
  // 状态文件损坏：fail closed —— 拒绝启动、退出码非 0、旧账原样保留
  for (const [label, content] of [['garbage', 'not json{{{'], ['wrong-shape', '42']]) {
    const badDir = tempState();
    const stateFile = path.join(badDir, 'state.json');
    fs.writeFileSync(stateFile, content);
    const proc = spawnConnector(badDir);
    const exit = await Promise.race([proc.exited, sleep(3_000).then(() => ({ code: 'timeout' }))]);
    if (exit.code === 'timeout') proc.child.kill('SIGKILL');
    check(S, `corrupt state (${label}) refuses to start`, exit.code === 2, JSON.stringify(exit));
    check(S, `corrupt state (${label}) left untouched on disk`,
      fs.readFileSync(stateFile, 'utf8') === content);
    check(S, `corrupt state (${label}) error mentions corrupt state`,
      /corrupt/.test(proc.stderr()), proc.stderr().slice(0, 160));
  }
}

// ------------------------------- S13 activity 轮询：单飞/超时/缺口/epoch
async function s13() {
  const S = 'S13-activity-polling';
  const dir = tempState();
  const feed = { activities: [], epoch: 'e1', delayMs: 0 };
  const seenAfters = [];
  let inflight = 0;
  let maxInflight = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/api/activity') { res.writeHead(404); res.end(); return; }
    seenAfters.push(Number(url.searchParams.get('after') ?? 0));
    inflight += 1; maxInflight = Math.max(maxInflight, inflight);
    let released = false;
    res.on('close', () => { if (!released) { released = true; inflight -= 1; } });
    const respond = () => {
      try {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ activities: feed.activities, hasNewer: false, epoch: feed.epoch }));
      } catch { /* 客户端已超时断开 */ }
    };
    if (feed.delayMs > 0) setTimeout(respond, feed.delayMs); else respond();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const daemon = await boot(dir, {
    DEP_ACTIVITY_URL: `http://127.0.0.1:${port}`,
    DEP_ACTIVITY_TIMEOUT_MS: '400',
  });
  try {
    submit(dir, ['--task', '13001', '--attempt', '1', '--title', '轮询观测', '--text', 'SYNTHETIC POLLED']);
    await daemon.waitForEvent((frame) => frame.id === 'dep-task-13001-a1');
    // 缺口：首条 activity id 从 5 开始（1..4 已滚出窗口），seq=77
    feed.activities = [{
      id: 5, kind: 'connector.event_received', inboundSeq: 77,
      sourceRef: expectedSourceRef('dep', { type: 'platform_task', id: '13001' }), metadata: { source: 'dep' },
    }];
    let state;
    const deadline1 = Date.now() + 8_000;
    while (Date.now() < deadline1) {
      state = readState(dir);
      if (state.events['dep-task-13001-a1']?.confirmation === 'received-inferred') break;
      await sleep(200);
    }
    check(S, 'poll binds unique candidate (received-inferred, seq 77)',
      state.events['dep-task-13001-a1']?.confirmation === 'received-inferred'
      && state.events['dep-task-13001-a1']?.inboundSeq === 77,
      JSON.stringify(state.events['dep-task-13001-a1']));
    check(S, 'gap before first observed id is noted (ids 1..4 unrecoverable)',
      state.notes.some((n) => n.kind === 'activity-gap'), JSON.stringify(state.notes));
    check(S, 'cursor advanced to 5', state.activityCursor === 5, `cursor=${state.activityCursor}`);
    // 超时：响应延迟 3s、客户端超时 400ms —— 轮询被中止但 connector 存活
    feed.delayMs = 3_000;
    feed.activities = [{
      id: 6, kind: 'task.created', inboundSeq: 77, summary: 't9 轮询工单', metadata: {},
    }];
    await sleep(4_500);
    const spec = await daemon.request('spec');
    check(S, 'connector stays alive through poll timeouts', spec.ok === true);
    feed.delayMs = 0;
    const deadline2 = Date.now() + 8_000;
    while (Date.now() < deadline2) {
      state = readState(dir);
      if (state.events['dep-task-13001-a1']?.confirmation === 'created-observed') break;
      await sleep(200);
    }
    check(S, 'after timeout recovery, task.created advances to created-observed (t9)',
      state.events['dep-task-13001-a1']?.confirmation === 'created-observed'
      && state.events['dep-task-13001-a1']?.taskId === 't9',
      JSON.stringify(state.events['dep-task-13001-a1']));
    // epoch 切换：游标重置为 0 并重新观测
    feed.epoch = 'e2';
    feed.activities = [];
    const seenBefore = seenAfters.length;
    const deadline3 = Date.now() + 8_000;
    let resetObserved = false;
    while (Date.now() < deadline3) {
      state = readState(dir);
      if (state.activityEpoch === 'e2' && seenAfters.slice(seenBefore).includes(0)) { resetObserved = true; break; }
      await sleep(200);
    }
    check(S, 'epoch change resets cursor (poll with after=0 seen again)', resetObserved,
      `epoch=${state.activityEpoch} afters=${JSON.stringify(seenAfters.slice(seenBefore))}`);
    check(S, 'epoch reset noted in state', state.notes.some((n) => n.kind === 'activity-epoch-reset'));
    check(S, 'old epoch association preserved as history, not reused',
      Object.keys(state.boundSeqs).length === 0
      && state.events['dep-task-13001-a1'].confirmation === 'reconciliation-required'
      && state.observationHistory.some(h => h.epoch === 'e1' && h.bindings['77'] === 'dep-task-13001-a1'));
    check(S, 'stdout purity', daemon.stdoutViolations.length === 0, daemon.stdoutViolations.join(';'));
  } finally {
    await daemon.stop();
  }
  // 单飞（独立启动、高超时）：响应延迟 3s > 轮询间隔 2s、超时放宽到
  // 10s —— 若无单飞，2s 与 4s 两次 tick 会并发重叠，服务端 inflight 达 2。
  feed.delayMs = 3_000;
  maxInflight = 0;
  const dir2 = tempState();
  const daemon2 = await boot(dir2, {
    DEP_ACTIVITY_URL: `http://127.0.0.1:${port}`,
    DEP_ACTIVITY_TIMEOUT_MS: '10000',
  });
  try {
    await sleep(5_500);
    check(S, 'single-flight: slow polls never overlap', maxInflight === 1, `maxInflight=${maxInflight}`);
  } finally {
    feed.delayMs = 0;
    await daemon2.stop();
    server.close();
  }
}

// ------------------------------------------------------------------- 主流程
if (WRITE_SAMPLES) {
  for (const file of fs.readdirSync(SAMPLES)) {
    if (/^S\d+-.*\.jsonl$/.test(file)) fs.rmSync(path.join(SAMPLES, file));
  }
}
const scenarios = [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13];
for (const scenario of scenarios) {
  try { await scenario(); } catch (error) {
    failures += 1;
    records.push({ scenario: scenario.name, step: 'scenario-completed', ok: false, detail: error.message });
    process.stderr.write(`ERROR ${scenario.name}: ${error.message}\n`);
  }
}
const byScenario = new Map();
for (const record of records) {
  if (!byScenario.has(record.scenario)) byScenario.set(record.scenario, []);
  byScenario.get(record.scenario).push(record);
}
for (const [name, list] of byScenario) {
  const passed = list.filter((r) => r.ok).length;
  process.stdout.write(`${name}: ${passed}/${list.length} checks passed\n`);
  if (WRITE_SAMPLES) {
    fs.writeFileSync(path.join(SAMPLES, `${name}.jsonl`),
      `${list.map((r) => JSON.stringify(r)).join('\n')}\n`, { flag: 'a' });
  }
}
process.stdout.write(failures === 0 ? 'ALL SCENARIOS PASSED\n' : `${failures} CHECK(S) FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
