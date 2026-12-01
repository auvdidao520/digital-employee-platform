#!/usr/bin/env node
// poll-activity.mjs — 真实联调时的 activity 观测采集（只读）
//
// 在用户本机、与 daemon 同机运行时使用：轮询 GET /api/activity 的
// after 游标直播尾，把每条 activity 追加写入证据文件，并持久化游标，
// 供联调记录 event→seq→task 的实际关联（口径见 ../FINDINGS.md）。
// 该观测面仅 loopback、仅 GET（http-api.mjs），本脚本不做任何写操作。
//
// 用法：
//   node scripts/poll-activity.mjs --base http://127.0.0.1:<端口> \
//     --out evidence/activity.jsonl [--cursor-file evidence/cursor.txt] \
//     [--interval 2000] [--once]
// 端口以本机实例配置/daemon 启动日志为准，脚本不猜默认端口。

import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}
const base = arg('base');
if (!base) { process.stderr.write('missing --base http://127.0.0.1:<port>\n'); process.exit(2); }
const out = path.resolve(arg('out', 'activity-evidence.jsonl'));
const cursorFile = arg('cursor-file', `${out}.cursor`);
const interval = Number(arg('interval', '2000'));
const once = process.argv.includes('--once');
fs.mkdirSync(path.dirname(out), { recursive: true });

let cursor = 0;
try { cursor = Number(fs.readFileSync(cursorFile, 'utf8').trim()) || 0; } catch { /* 从头 */ }

async function pollOnce() {
  const url = `${base.replace(/\/$/, '')}/api/activity?after=${cursor}&limit=100`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const feed = await response.json();
  const activities = Array.isArray(feed.activities) ? feed.activities : [];
  for (const activity of activities) {
    fs.appendFileSync(out, `${JSON.stringify(activity)}\n`);
    if (typeof activity.id === 'number' && activity.id > cursor) cursor = activity.id;
    const tag = activity.kind?.startsWith('task.') || activity.kind?.includes('event')
      ? `  <- seq=${activity.inboundSeq ?? 'null'} status=${activity.status ?? ''} ${activity.summary ?? ''}`.slice(0, 160)
      : '';
    process.stdout.write(`#${activity.id} ${activity.kind}${tag}\n`);
  }
  fs.writeFileSync(cursorFile, String(cursor));
  return feed.hasNewer === true;
}

process.stdout.write(`polling ${base}/api/activity from cursor ${cursor}; evidence -> ${out}\n`);
for (;;) {
  try {
    let hasNewer = await pollOnce();
    while (hasNewer) hasNewer = await pollOnce();
  } catch (error) {
    process.stderr.write(`poll failed: ${error.message}\n`);
    if (once) process.exit(1);
  }
  if (once) break;
  await new Promise((resolve) => setTimeout(resolve, interval));
}
