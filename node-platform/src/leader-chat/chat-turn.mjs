
import { createHash } from 'node:crypto';
import { chatEventIdFor } from '../../../tools/dep-connector-poc/text-attachment.mjs';

const SCOPED_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_IN_BYTES = 16 * 1024;
const MAX_OUT_BYTES = 32 * 1024;

const identifier = (value, name) => {
  if (typeof value !== 'string' || !SCOPED_ID.test(value)) throw new TypeError('Invalid '+name);
  return value;
};
const body = (text, limit) => {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text,'utf8') > limit) {
    throw new TypeError('Missing or oversized chat body');
  }
  return text;
};
const key = (prefix, ...parts) => prefix + createHash('sha256')
  .update(JSON.stringify(parts)).digest('base64url');

// The bridge passes an already-authorized account and a conversation loaded
// through its ownership check, never a model-supplied account or raw HTTP ID.
export function buildChatTurn(binding, { turnId, text, receivedAt }) {
  const instance = identifier(binding?.instance,'connector instance');
  const tenant = identifier(binding?.tenantId,'tenant');
  const account = identifier(binding?.accountId,'account');
  const conversation = identifier(binding?.conversationId,'conversation');
  const turn = identifier(turnId,'turn');
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0) throw new TypeError('Invalid persisted message time');
  const tenantId = key('dep-tenant-',instance,tenant);
  const actorId = key('dep-actor-',instance,tenant,account);
  const chatId = key('dep-chat-',instance,tenant,account,conversation);
  const messageId = key('dep-chat-msg-',chatId,turn);
  const eventId = chatEventIdFor(messageId);
  const scope = Object.freeze({ instance, tenantId, chatId, messageId, eventId });
  return {
    scope,
    event: {
      protocol_version:'0.2', type:'EVENT', connector:instance, instance,
      id:eventId, kind:'message.created', occurred_at:receivedAt,
      subject:{ type:'conversation', id:chatId },
      actor:{ type:'user', id:actorId },
      conversation:{ id:chatId, type:'p2p', tenant_id:tenantId },
      message:{ id:messageId, type:'text' },
      content:{ text:body(text,MAX_IN_BYTES) },
      reply_route:{ action:'message.reply', input:{message_id:messageId} },
    },
  };
}

// Called on a normalized final receipt from the trusted connector store.
// A queued task, interim action, or sibling account's receipt is not a reply.
export function exactChatReply(scope, receipt) {
  if (!receipt || receipt.state === 'pending') return null;
  if (receipt.state !== 'committed' || receipt.final !== true ||
      receipt.action !== 'message.reply' || receipt.content?.type !== 'markdown' ||
      receipt.instance !== scope.instance || receipt.tenantId !== scope.tenantId ||
      receipt.chatId !== scope.chatId || receipt.messageId !== scope.messageId ||
      receipt.eventId !== scope.eventId) {
    throw new Error('Chat reply does not match the authorized turn');
  }
  return { replyId:identifier(receipt.replyId,'reply ID'), markdown:body(receipt.content.text,MAX_OUT_BYTES) };
}
