// fake-daemon.mjs — 本地 fake Core（仅协议层模拟，不是 SuperAgent）
//
// 按 External Connector 0.2 的对端行为模拟 Core 侧：
// - 以子进程拉起 connector（env PERSONAL_AGENT_CONNECTOR_CONFIG 形状与
//   daemon 的 childConfig() 一致：channel/instance/dataDir/tempDir/projectDir）；
// - REQUEST/RESULT 按 id 相关；stdout 每一行都必须是合法协议帧，否则记
//   「stdout 污染」失败（协议要求 stdout 只写协议帧）；
// - 收到 EVENT 后按 (instance, id) 记账本：新事件分配递增 seq 并合成
//   公开形态的 connector.event_received activity（字段形状照
//   rowToPublicActivity：inboundSeq/sourceRef/metadata 白名单）；
//   重复 (instance, id) 合成 message.duplicate（metadata 只有 reason，
//   无 inboundSeq —— 与 harness.mjs 源码一致）；
// - 可选合成 task.created（inboundSeq=origin seq，工单号在 summary 首段，
//   metadata.task 在真实公开 feed 中会被白名单过滤，本 fake 直接按
//   过滤后的形状给出，即 metadata 不含 task）；
// - injectAction 按 outbox 语义发 action REQUEST：payload.input 带
//   message_id、content{type:markdown,text}、idempotency_key。
//   注意：真实 idempotency_key 由 Core 内部派生（ld_ 前缀），fake 用
//   ld_fake_<n> 占位，**不代表**真实派生规则。
//
// 本 fake 只证明 connector 的协议行为，不证明真实 daemon 的任何行为；
// 真实实例联调见 ../real-instance-checklist.md（当前 BLOCKED）。

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectedSourceRef } from '../correlate.mjs';

const CONNECTOR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'connector.mjs');
let requestCounter = 0;
let keyCounter = 0;

export class FakeDaemon {
  constructor({ stateDir, env = {} } = {}) {
    this.stateDir = stateDir;
    this.pending = new Map(); // request id -> {resolve, reject, timer}
    this.events = []; // 收到的 EVENT 信封（按到达顺序）
    this.ledger = new Map(); // `${instance}\0${id}` -> seq
    this.seq = 0;
    this.taskCounter = 0;
    this.activities = []; // 合成的公开形态 activity
    this.activityId = 0;
    this.stdoutViolations = [];
    this.stderrLines = [];
    this.env = env;
    this.child = null;
    this.exited = null;
  }

  start() {
    const config = {
      channel: 'dep', instance: 'dep',
      dataDir: this.stateDir, tempDir: this.stateDir, projectDir: this.stateDir,
    };
    this.child = spawn(process.execPath, [CONNECTOR], {
      env: {
        ...process.env,
        PERSONAL_AGENT_CONNECTOR_CONFIG: JSON.stringify(config),
        DEP_STATE_DIR: this.stateDir,
        DEP_ACTIVITY_URL: '', // fake 回归不走 HTTP 观测面，关联用合成 activity 直喂 correlate
        ...this.env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.exited = new Promise((resolve) => this.child.once('exit', (code, signal) => resolve({ code, signal })));
    createInterface({ input: this.child.stderr }).on('line', (line) => this.stderrLines.push(line));
    createInterface({ input: this.child.stdout }).on('line', (line) => this.#onLine(line));
    return this;
  }

  #onLine(line) {
    let frame;
    try { frame = JSON.parse(line); } catch {
      this.stdoutViolations.push(`non-JSON stdout line: ${line.slice(0, 120)}`);
      return;
    }
    if (frame.protocol_version !== '0.2' || !['SPEC', 'REQUEST', 'RESULT', 'EVENT', 'STATUS'].includes(frame.type)) {
      this.stdoutViolations.push(`invalid protocol frame: ${line.slice(0, 120)}`);
      return;
    }
    if (frame.type === 'RESULT') {
      const pending = this.pending.get(frame.request_id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(frame.request_id);
        pending.resolve(frame);
      }
      return;
    }
    if (frame.type === 'EVENT') {
      this.events.push(frame);
      this.#ingest(frame);
    }
  }

  #ingest(frame) {
    const key = `${frame.instance}\0${frame.id}`;
    if (this.ledger.has(key)) {
      // 与 harness.mjs 一致：duplicate 只记 reason，无 inboundSeq、无 event id。
      this.activities.push({
        id: ++this.activityId, kind: 'message.duplicate', category: 'message',
        severity: 'info', priority: 5, title: '重复事件', summary: '同一来源事件已经接收过',
        conversationRef: null, sourceRef: null, sourceType: null, sourceName: null,
        turnId: null, inboundSeq: null, outboxId: null, status: 'DUPLICATE',
        metadata: { reason: 'deduplicated' }, createdAtMs: Date.now(),
      });
      return;
    }
    const seq = ++this.seq;
    this.ledger.set(key, seq);
    this.activities.push({
      id: ++this.activityId, kind: 'connector.event_received', category: 'message',
      severity: 'info', priority: 50, title: '收到事件', summary: [frame.content?.title, frame.content?.text].filter(Boolean).join('\n'),
      conversationRef: null,
      sourceRef: expectedSourceRef(frame.instance, frame.subject),
      sourceType: 'event', sourceName: null,
      turnId: null, inboundSeq: seq, outboxId: null, status: null,
      metadata: { source: frame.connector, eventKind: frame.kind },
      createdAtMs: Date.now(),
    });
  }

  // 模拟 Router 建单成功：为指定事件合成 task.created（真实流程中是否
  // 建单是 Router 的模型决策，fake 只在场景显式要求时合成）。
  synthesizeTaskCreated(eventId, title = '') {
    const frame = this.events.find((item) => item.id === eventId);
    if (!frame) throw new Error(`unknown event ${eventId}`);
    const seq = this.ledger.get(`${frame.instance}\0${frame.id}`);
    const taskId = `t${++this.taskCounter}`;
    this.activities.push({
      id: ++this.activityId, kind: 'task.created', category: 'task',
      severity: 'info', priority: 50, title: '工单建立', summary: `${taskId} ${title || frame.content?.title || ''}`.trim(),
      conversationRef: null, sourceRef: null, sourceType: null, sourceName: null,
      turnId: null, inboundSeq: seq, outboxId: null, status: null,
      metadata: {}, // metadata.task 在真实公开 feed 中被白名单过滤，此处按过滤后形状
      createdAtMs: Date.now(),
    });
    return taskId;
  }

  request(operation, payload = {}, timeoutMs = 5_000) {
    const id = `fake-req-${++requestCounter}`;
    const frame = { protocol_version: '0.2', type: 'REQUEST', id, operation, payload };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting RESULT for ${operation}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(frame)}\n`);
    });
  }

  // 按 outbox 语义注入一次回传投递；同 idempotencyKey 重复调用即模拟
  // Core 对 UNCERTAIN 的同键重试。
  async injectAction({ name = 'message.reply', messageId, text, idempotencyKey }) {
    const key = idempotencyKey ?? `ld_fake_${++keyCounter}`;
    const result = await this.request('action', {
      name,
      input: {
        message_id: messageId,
        content: { type: 'markdown', text },
        idempotency_key: key,
      },
    });
    return { result, idempotencyKey: key };
  }

  async waitForEvent(predicate, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.events.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('timeout waiting for EVENT');
  }

  async stop() {
    try { await this.request('stop', {}, 2_000); } catch { this.child.kill('SIGTERM'); }
    return this.exited;
  }

  kill() { this.child?.kill('SIGKILL'); }
}
