#!/usr/bin/env node
// submit.mjs — 向 dep connector 的待发队列投递一个平台任务事件。
//
// 生产形态下这一步由平台后端在建单/答复/打回时调用；PoC 中用它模拟。
// 事件 id 确定性生成（dep-task-<任务ID>-a<尝试> / -q<追问序号>），
// 同一尝试的重试必须复用同一 id —— 本脚本同参数重复运行只会得到同一
// 信封，队列合并时按 id 去重，不会产生第二个事件。
// 队列形态：一事件一文件（queue/<事件id>.json，tmp+rename 原子写），
// 与 connector 的消费、与其他 submit 进程之间无共享整表重写，并发
// 投递不丢事件（PR #73 CR 修订，旧 queue.json 数组已废弃）。
//
// 用法：
//   node submit.mjs --state ./.dep-state --task 102 --attempt 1 \
//     --title "给登录页加记住我" --text "任务全文……"
//   node submit.mjs --state ./.dep-state --task 102 --followup 1 \
//     --title "答复追问" --text "文件在 src/login 页面目录下"
//   node submit.mjs --state ./.dep-state --file event-spec.json
//     spec: { taskId, attempt?, followup?, title, text, actorId? }

import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const stateDir = path.resolve(arg('state', process.env.DEP_STATE_DIR || '.dep-state'));
fs.mkdirSync(stateDir, { recursive: true });
const queueDir = path.join(stateDir, 'queue');
fs.mkdirSync(queueDir, { recursive: true });
const legacyQueueFile = path.join(stateDir, 'queue.json'); // 旧形态，仅作已排队检查

let spec;
if (arg('file')) {
  spec = JSON.parse(fs.readFileSync(arg('file'), 'utf8'));
} else {
  spec = {
    taskId: arg('task'),
    attempt: arg('attempt') ? Number(arg('attempt')) : null,
    followup: arg('followup') ? Number(arg('followup')) : null,
    title: arg('title', ''),
    text: arg('text', ''),
    actorId: arg('actor', 'dep:space-owner'),
  };
}
if (!spec.taskId) { process.stderr.write('missing --task / spec.taskId\n'); process.exit(2); }
if (spec.attempt == null && spec.followup == null) spec.attempt = 1;

const instance = process.env.DEP_CONNECTOR_NAME || 'dep';
const isFollowup = spec.followup != null;
const eventId = isFollowup
  ? `dep-task-${spec.taskId}-q${spec.followup}`
  : `dep-task-${spec.taskId}-a${spec.attempt}`;
const replyMessageId = isFollowup
  ? `${spec.taskId}:q${spec.followup}`
  : `${spec.taskId}:a${spec.attempt}`;

const envelope = {
  protocol_version: '0.2',
  type: 'EVENT',
  connector: instance,
  instance,
  id: eventId,
  kind: isFollowup ? 'platform_task.followup' : 'platform_task.submitted',
  occurred_at: Date.now(),
  ...(isFollowup && spec.boundFollowup===true ? { bound_followup:true } : {}),
  subject: { type: 'platform_task', id: String(spec.taskId) },
  actor: { id: spec.actorId || 'dep:space-owner', type: 'user' },
  content: { title: spec.title || '', text: spec.text || '', attachments: spec.attachment ? [spec.attachment] : [] },
  ...(spec.attachment ? { message: { id: replyMessageId, type: 'file' } } : {}),
  reply_route: { action: 'message.reply', input: { message_id: replyMessageId } },
};

const target = path.join(queueDir, `${eventId}.json`);
if (fs.existsSync(target)) {
  process.stdout.write(`already queued: ${eventId}\n`);
  process.exit(0);
}
try {
  const legacy = JSON.parse(fs.readFileSync(legacyQueueFile, 'utf8'));
  if (Array.isArray(legacy) && legacy.some((item) => item.id === eventId)) {
    process.stdout.write(`already queued: ${eventId}\n`);
    process.exit(0);
  }
} catch { /* 无旧队列文件，继续 */ }
const tmp = `${target}.tmp-${process.pid}`;
fs.writeFileSync(tmp, JSON.stringify(envelope, null, 2));
fs.renameSync(tmp, target);
process.stdout.write(`queued: ${eventId} (subject platform_task:${spec.taskId}, reply message_id ${replyMessageId})\n`);
