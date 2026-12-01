// correlate.mjs — activity 观测关联（纯函数，可独立测试）
//
// 依据（上游 volcengine/OpenViking feat/vika@96c5e6c9，逐文件核对）：
// - daemon 的 activities 表把 inbound_seq 存为一等列，HTTP 公开形态
//   （store.mjs rowToPublicActivity）暴露 inboundSeq / kind / summary /
//   sourceRef / metadata（白名单过滤后）。
// - 事件入账时（store.mjs ingest）记录 kind=connector.event_received 的
//   activity，inboundSeq = 该事件在 connector_events 账本中的 seq；
//   但其 metadata 只有 {chatType, messageType, source, eventKind,
//   filterReason, latencyMs}，**不含 event id**。
// - task.created（tasks.mjs）以 inboundSeq=origin.seq 记录，工单号只在
//   summary 首段（"t<N> 标题"）；metadata.task 会被公开白名单过滤掉
//   （PUBLIC_METADATA_KEYS 不含 task），HTTP 面拿不到结构化工单号字段。
// - message.duplicate（harness.mjs）只有 metadata{reason:'deduplicated'}
//   与 conversationKey，**没有 inboundSeq、没有 event id**，永远不能
//   归属到某个具体事件 —— 本模块对它只记 note，绝不做绑定。
// - 非 chat 事件的 sourceRef 是确定性可算的：resolveActivitySource 对
//   无 chat 的入账行取 opaqueRef(JSON.stringify([connector_instance,
//   subject_type, subject_id]))，opaqueRef = sha256 hex 前 12 位
//   （logger.mjs）。connector 自己知道 instance 与 subject，因此可以
//   在本地算出期望 sourceRef 做匹配。
//
// 结论口径（与 FINDINGS.md 一致）：event id 与 inboundSeq 之间**不存在**
// 任一单条公开记录直连；绑定只能在候选唯一时按 sourceRef 推断。
// 同一 sourceRef 有多个待确认事件并存时，顺序无法证明对应关系，
// **不绑定、歧义保持未确认**（PR #73 CR 修订，原「按发出顺序取最早」
// 口径已废弃）。因此本模块给出的确认分三档，措辞不得升级：
//   unconfirmed        尚未确认：未观测到匹配的 received/created，或候选歧义
//   received-inferred  已收到（推断）：sourceRef 匹配且候选唯一，绑定到某个 seq
//   created-observed   已建工单：同一 seq 出现 task.created，工单号取自 summary

import { createHash } from 'node:crypto';

export function opaqueRef(value) {
  if (!value) return undefined;
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

// 非 chat 事件 activity 的 sourceRef 期望值（store.mjs resolveActivitySource）
export function expectedSourceRef(instance, subject) {
  return opaqueRef(JSON.stringify([instance, subject.type, subject.id]));
}

// task.created 的 summary 形如 "t12 修复登录页" —— 工单号是首段 token。
export function taskIdFromSummary(summary) {
  if (typeof summary !== 'string') return null;
  const first = summary.trim().split(/\s+/)[0];
  return /^t\d+$/.test(first) ? first : null;
}

// state: {
//   events: { [eventId]: {
//     envelope, confirmation, inboundSeq, taskId, binding
//   } },
//   boundSeqs: { [seq]: eventId },
//   notes: [ { kind, detail } ]
// }
// activities: 公开形态数组（rowToPublicActivity 的输出形状），按 id 升序传入。
// 返回 { bindings: [{eventId, seq, level}], notes: [...] }，并就地更新 state。
export function correlate(state, activities) {
  const bindings = [];
  const notes = [];
  const sorted = [...activities].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  for (const activity of sorted) {
    if (activity.kind === 'message.duplicate') {
      // 无 inboundSeq、无 event id：只能记一笔“发生过重复投递”，不能归属。
      notes.push({
        kind: 'duplicate-unattributable',
        detail: 'message.duplicate 不携带 event id 与 inboundSeq，不能作为任何具体事件的接收确认',
        activityId: activity.id ?? null,
      });
      continue;
    }
    if (activity.kind === 'connector.event_received' || activity.kind === 'message.received') {
      const seq = activity.inboundSeq;
      if (seq == null) {
        notes.push({ kind: 'received-without-seq', detail: 'received 类 activity 缺 inboundSeq，跳过', activityId: activity.id ?? null });
        continue;
      }
      if (state.boundSeqs[seq]) continue; // 已绑定，幂等
      // 候选：同 sourceRef、尚未绑定、已发出（有 emittedAt）的事件。
      // 候选唯一才绑定；多个候选并存时顺序不能证明对应关系，不绑定、
      // 不占用该 seq，全部候选保持未确认（歧义口径，PR #73 CR 修订）。
      const candidates = Object.values(state.events)
        .filter((rec) => rec.confirmation === 'unconfirmed' && !rec.inboundSeq && rec.emittedAt
          && expectedSourceRef(rec.envelope.instance, rec.envelope.subject) === activity.sourceRef)
        .sort((a, b) => a.emittedAt - b.emittedAt);
      if (candidates.length === 0) {
        notes.push({
          kind: 'received-unmatched',
          detail: `seq=${seq} 的 received 无匹配的待确认事件（sourceRef=${activity.sourceRef}）`,
          activityId: activity.id ?? null,
        });
        continue;
      }
      if (candidates.length > 1) {
        notes.push({
          kind: 'binding-ambiguous-peers',
          detail: `seq=${seq} 有 ${candidates.length} 个同 sourceRef 待确认事件（${candidates.map((c) => c.envelope.id).join(', ')}），顺序无法证明对应关系，未做绑定，歧义保持未确认`,
          activityId: activity.id ?? null,
        });
        continue;
      }
      const rec = candidates[0];
      rec.inboundSeq = seq;
      rec.confirmation = 'received-inferred';
      rec.binding = 'inferred-by-sourceref-unique';
      state.boundSeqs[seq] = rec.envelope.id;
      bindings.push({ eventId: rec.envelope.id, seq, level: 'received-inferred' });
      continue;
    }
    if (activity.kind === 'task.created') {
      const seq = activity.inboundSeq;
      const eventId = seq == null ? null : state.boundSeqs[seq];
      if (!eventId) {
        notes.push({
          kind: 'created-unbound',
          detail: `task.created 的 inboundSeq=${seq} 未绑定到任何事件（可能先于 received 被观测，或 received 已滚出窗口）`,
          activityId: activity.id ?? null,
        });
        continue;
      }
      const rec = state.events[eventId];
      rec.taskId = taskIdFromSummary(activity.summary);
      rec.confirmation = 'created-observed';
      bindings.push({ eventId, seq, level: 'created-observed', taskId: rec.taskId });
      continue;
    }
    // 其余 task.* / agent.* 等只作遥测，不参与确认推进。
  }
  state.notes.push(...notes);
  return { bindings, notes };
}
