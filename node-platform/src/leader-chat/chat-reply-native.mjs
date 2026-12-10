
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { exactChatReply } from './chat-turn.mjs';

// Only operational SQLite errors are recoverable here. A broken schema,
// malformed data or mismatched receipt must never look like "no reply".
const unavailableSqliteCodes=new Set([5,6,10,14]); // BUSY, LOCKED, IOERR, CANTOPEN
export class NativeReplyUnavailable extends Error {
  constructor(cause){super('Vika reply store temporarily unavailable',{cause});}
}

// dbPath is private, boot-time native configuration. Scopes come from the
// authenticated turn builder; the HTTP client never supplies them directly.
export function readVikaChatReplies(dbPath, scopes) {
  if (typeof dbPath !== 'string' || !path.isAbsolute(dbPath) ||
      !Array.isArray(scopes) || scopes.some(scope=>!scope)) {
    throw new TypeError('Missing configured Vika database or turn scope');
  }
  if(scopes.length===0)return [];
  let db;
  try {
    db=new DatabaseSync(dbPath,{readOnly:true});
    const lookup=db.prepare(
      "SELECT o.payload_json AS payload, o.remote_message_id AS remoteId, j.detail_json AS detail "+
      "FROM connector_events AS e "+
      "JOIN outbox AS o ON o.inbound_seq=e.seq AND o.connector=e.connector_instance "+
      "                 AND o.chat_id=e.chat_id AND o.conv_key=e.conv_key "+
      "JOIN cognition_journal AS j ON j.dedupe_key=('outbox:' || o.id) "+
      "                  AND j.kind='outbound' AND j.chat_id=e.chat_id "+
      "                  AND j.status='COMMITTED' AND j.message_id=o.remote_message_id "+
      "WHERE e.connector_instance=? AND e.tenant_key=? AND e.chat_id=? AND e.event_id=? "+
      "  AND e.message_id=? AND e.kind='message.created' AND e.chat_type='p2p' "+
      "  AND o.action='message.reply' AND o.status='SENT' AND o.caller='agent' "+
      "  AND o.remote_message_id IS NOT NULL AND j.runtime_token IS NOT NULL "+
      "  AND CASE WHEN json_valid(j.detail_json) THEN json_type(j.detail_json,'$.interim') IS NULL ELSE 0 END "+
      "ORDER BY o.id LIMIT 2"
    );
    return scopes.map(scope=>{
      const rows=lookup.all(scope.instance,scope.tenantId,scope.chatId,scope.eventId,scope.messageId);
      if(rows.length===0)return null;
      if(rows.length!==1)throw new Error('More than one committed final reply for this chat turn');
      const [row]=rows;
      const payload=JSON.parse(row.payload);
      const detail=JSON.parse(row.detail);
      if(detail.action!=='message.reply'||detail.source!==scope.instance||detail.connectorInstance!==scope.instance||
         payload.message_id!==scope.messageId) throw new Error('Native reply has inconsistent provenance');
      return exactChatReply(scope,{ ...scope,state:'committed',final:true,action:'message.reply',
        replyId:row.remoteId,content:payload.content });
    });
  } catch(error) {
    if(error?.code==='ERR_SQLITE_ERROR' && Number.isInteger(error.errcode) &&
       unavailableSqliteCodes.has(error.errcode & 0xff))throw new NativeReplyUnavailable(error);
    throw error;
  } finally {db?.close();}
}

export function readVikaChatReply(dbPath,scope){
  return readVikaChatReplies(dbPath,[scope])[0];
}
