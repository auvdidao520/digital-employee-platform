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
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
  // (c) 同 subject 两事件：按顺序绑定；task.created 只推进其 seq 对应事件
  {
    const state = { events: { e1: mkEvent('e1', 'A', 1), e2: mkEvent('e2', 'A', 2) }, boundSeqs: {}, notes: [] };
    correlate(state, [received(1, 8, 'A'), received(2, 9, 'A'),
      { id: 3, kind: 'task.created', inboundSeq: 9, summary: 't4 标题', metadata: {} }]);
    check(S, '(c) order binding: e1 received-inferred(seq 8), e2 created-observed(seq 9)',
      state.events.e1.inboundSeq === 8 && state.events.e1.confirmation === 'received-inferred'
      && state.events.e2.inboundSeq === 9 && state.events.e2.confirmation === 'created-observed',
      JSON.stringify({ e1: state.events.e1, e2: state.events.e2 }));
    check(S, '(c) ambiguity note recorded', state.notes.some((n) => n.kind === 'binding-ambiguous-peers'));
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
    bindingRule: 'sourceRef + arrival order (inference, labelled received-inferred)',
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

// ------------------------------------------------------------------- 主流程
if (WRITE_SAMPLES) {
  for (const file of fs.readdirSync(SAMPLES)) {
    if (/^S\d+-.*\.jsonl$/.test(file)) fs.rmSync(path.join(SAMPLES, file));
  }
}
const scenarios = [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10];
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
