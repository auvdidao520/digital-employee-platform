import { DatabaseSync } from 'node:sqlite';

const stages = new Map([
  ['queued', '已派单'], ['pending', '已派单'], ['running', '执行中'],
  ['waiting', '待答复'], ['waiting_user', '待答复'], ['blocked', '执行受阻'],
  ['done', '已完成'], ['failed', '执行失败'], ['stopped', '已停止'],
  ['cancelled', '已停止'], ['closed', '已关闭'], ['dropped', '已关闭'],
]);

// Scope is rebuilt from the authenticated Java account and its saved turn.
// The browser cannot supply a native ID, requester, or route to this query.
export function readNativeWorkOrders(dbPath, turns) {
  if (!turns.length) return [];
  const db = new DatabaseSync(dbPath, {readOnly:true});
  try {
    db.exec('PRAGMA query_only=ON');
    const lookup = db.prepare(`
      SELECT t.id, t.title, t.status
      FROM connector_events e JOIN tasks t
        ON t.origin_seq=e.seq AND t.origin_event=e.event_id
        AND t.origin_instance=e.connector_instance AND t.origin_scope=e.conv_key
        AND t.origin_chat=e.chat_id AND t.origin_message=e.message_id
        AND t.origin_chat_type=e.chat_type AND t.requester_id=e.sender_id
      WHERE e.connector_instance=? AND e.tenant_key=? AND e.chat_id=?
        AND e.event_id=? AND e.message_id=? AND e.sender_id=?
        AND e.kind='message.created' AND e.chat_type='p2p' AND t.parent_id IS NULL
      ORDER BY t.created_at_ms, t.id
    `);
    return turns.map(({scope, event}) =>
      lookup.all(scope.instance, scope.tenantId, scope.chatId, scope.eventId, scope.messageId, event.actor.id)
        .filter(row => /^t[1-9][0-9]{0,15}$/.test(row.id))
        .map(row => ({
          id:row.id,
          title:typeof row.title==='string'&&row.title.trim() ? row.title.trim().slice(0,180) : '数字领导派工',
          status:stages.get(row.status) ?? '状态待核对',
          // Non-terminal states keep the page polling past the reply-wait deadline,
          // so a waiting/blocked order still updates to its final reply live.
          active:['queued','pending','running','waiting','waiting_user','blocked'].includes(row.status),
        }))
    );
  } finally {
    db.close();
  }
}
