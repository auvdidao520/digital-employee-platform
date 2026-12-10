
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
