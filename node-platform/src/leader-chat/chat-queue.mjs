
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { buildChatTurn } from './chat-turn.mjs';
import { attachmentReference, chatAttachmentCapability, chatAttachmentFileKey, ensureTextAttachment } from '../../../tools/dep-connector-poc/text-attachment.mjs';

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file,'utf8')); }
  catch(e) { if(e.code==='ENOENT') return null; throw e; }
}
function checkSame(existing, incoming) {
  if(!isDeepStrictEqual(existing,incoming)) throw new Error('Turn ID already has different content');
}
async function persisted(root, event) {
  const ledger=await readJson(path.join(root,'state.json'));
  if(ledger===null) return false;
  if(!ledger.events || typeof ledger.events!=='object' || Array.isArray(ledger.events)) {
    throw new Error('Unrecognized connector ledger; not enqueueing');
  }
  if(!Object.hasOwn(ledger.events,event.id)) return false;
  checkSame(ledger.events[event.id]?.envelope,event);
  return true;
}

function matchesQueuedTurn(existing, event, turn) {
  if(!existing || typeof existing!=='object' || Array.isArray(existing)) return false;
  if(existing.id!==event.id || existing.kind!==event.kind ||
     existing.occurred_at!==event.occurred_at ||
     existing.actor?.id!==event.actor.id ||
     existing.conversation?.id!==event.conversation.id ||
     existing.message?.id!==event.message.id ||
     existing.content?.text!==event.content.text) return false;
  // Attachment envelopes carry a staged reference the saved turn cannot
  // rebuild; the per-message capability identifies that exact attachment.
  if(turn.attachmentId) {
    const attachments=existing.content?.attachments;
    if(!Array.isArray(attachments) || !attachments.some(a=>a?.id===turn.capability)) return false;
  }
  return true;
}

// Reconcile a saved turn against the execution queue by its deterministic
// event id. True only when the queue file or the connector ledger holds this
// exact turn; false only when both are definitively absent. Corrupt or
// mismatched queue state throws: delivery is unknown, never "undelivered".
export async function chatTurnQueued(stateDirectory, binding, turn) {
  const {event}=buildChatTurn(binding,turn);
  let root;
  try { root=await fs.realpath(stateDirectory); }
  catch(e) { if(e.code==='ENOENT' || e.code==='ENOTDIR') return false; throw e; }
  let ledger;
  try { ledger=await readJson(path.join(root,'state.json')); }
  catch(e) { if(e.code!=='ENOTDIR') throw e; ledger=null; }
  if(ledger!==null) {
    if(!ledger.events || typeof ledger.events!=='object' || Array.isArray(ledger.events)) {
      throw new Error('Unrecognized connector ledger; delivery unknown');
    }
    if(Object.hasOwn(ledger.events,event.id)) {
      if(!matchesQueuedTurn(ledger.events[event.id]?.envelope,event,turn)) {
        throw new Error('Connector ledger entry does not match the saved turn; delivery unknown');
      }
      return true;
    }
  }
  const d=path.join(root,'queue');
  try {
    if(await fs.realpath(d)!==d) throw new Error('Connector queue must be a directory inside its state; delivery unknown');
  } catch(e) {
    if(e.code==='ENOENT' || e.code==='ENOTDIR') return false;
    throw e;
  }
  let queued;
  try { queued=await readJson(path.join(d,event.id+'.json')); }
  catch(e) { if(e.code==='ENOTDIR') return false; throw e; }
  if(queued===null) return false;
  if(!matchesQueuedTurn(queued,event,turn)) {
    throw new Error('Queued chat turn does not match the saved turn; delivery unknown');
  }
  return true;
}

// Accept only a canonical turn read by the authenticated platform, and a
// configured connector data directory. A successful receipt is not a reply.
export async function queueChatTurn(stateDirectory, binding, turn, attachment) {
  const {scope,event}=buildChatTurn(binding,turn);
  const root=await fs.realpath(stateDirectory);
  if(Boolean(attachment)!==Boolean(turn.attachmentId))throw new Error('Attachment does not match the saved turn');
  if(attachment){
    if(!chatAttachmentCapability.test(turn.capability??'')||turn.attachmentName!==attachment.name){
      throw new Error('Attachment capability does not match the saved turn');
    }
    const {id:sha256,...ref}=attachmentReference(attachment);
    const storageKey=chatAttachmentFileKey(event.actor.id,turn.attachmentId);
    event.content.attachments=[{...ref,id:turn.capability,sha256,storage_key:storageKey}];
    // Originals are immutable and already quota-limited. Reuse one private file per
    // authorized upload, while keeping the media capability specific to this message.
    ensureTextAttachment(root,storageKey,attachment);
  }
  const d=path.join(root,'queue');
  await fs.mkdir(d,{recursive:true,mode:0o700});
  if(await fs.realpath(d)!==d) throw new Error('Connector queue must be a directory inside its state');
  if(await persisted(root,event)) return {state:'handed-off',scope};
  const target=path.join(d,event.id+'.json');
  const tmp=path.join(d,'.'+event.id+'.'+randomUUID()+'.tmp');
  const h=await fs.open(tmp,'wx',0o600);
  try {
    try { await h.writeFile(JSON.stringify(event)); await h.sync(); } finally { await h.close(); }
    for(let i=0;i<3;i++){
      if(await persisted(root,event))return {state:'handed-off',scope};
      try { await fs.link(tmp,target); }
      catch(e){
        if(e.code!=='EEXIST')throw e;
        const existing=await readJson(target);
        if(existing===null)continue; // Connector can take it between our reads.
        checkSame(existing,event);
        return {state:'queued',scope};
      }
      return {state:(await persisted(root,event))?'handed-off':'queued',scope};
    }
    throw new Error('Queue changed while enqueueing; retry the same persisted turn');
  } finally { await fs.unlink(tmp); }
}
