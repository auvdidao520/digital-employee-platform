
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { originalUploadStore } from '../src/original-upload.mjs';
import { parseTextAttachment } from '../../tools/dep-connector-poc/text-attachment.mjs';
import { withPlatformConnector } from '../test-support/leader-platform-connector.mjs';
import { chatTurnQueued, queueChatTurn } from '../src/leader-chat/chat-queue.mjs';

const binding={instance:'dep',tenantId:'test-tenant',accountId:'account-a',conversationId:'chat-a'};
const turn={turnId:'turn-1',text:'这是隔离的连接器协议验证。',receivedAt:1796841200000};
async function inTemp(t){
 const temporaryRoot=await fs.realpath(os.tmpdir());
 const d=await fs.mkdtemp(path.join(temporaryRoot,'dep-chat-queue-'));
 t.after(async()=>{
  const target=await fs.realpath(d);
  if(path.dirname(target)!==temporaryRoot || !/^dep-chat-queue-[A-Za-z0-9]+$/.test(path.basename(target))) throw new Error('Refusing to clean unexpected test path');
  await fs.rm(target,{recursive:true,force:true});
 });
 return d;
}
test('two concurrent writes of the same turn publish one complete JSON file',async t=>{
 const root=await inTemp(t);
 const both=await Promise.all([queueChatTurn(root,binding,turn),queueChatTurn(root,binding,turn)]);
 assert.deepEqual(both[0],both[1]);
 assert.equal(both[0].state,'queued');
 const f=await fs.readdir(path.join(root,'queue'));
 assert.deepEqual(f,[both[0].scope.eventId+'.json']);
 const obj=JSON.parse(await fs.readFile(path.join(root,'queue',f[0]),'utf8'));
 assert.equal(obj.content.text,turn.text);
 assert.equal(obj.kind,'message.created');
});
test('changing a queued turn does not overwrite it',async t=>{
 const root=await inTemp(t);
 const a=await queueChatTurn(root,binding,turn);
 await assert.rejects(queueChatTurn(root,binding,{...turn,text:'different'}),/different content/);
 assert.equal(JSON.parse(await fs.readFile(path.join(root,'queue',a.scope.eventId+'.json'),'utf8')).content.text,turn.text);
});
test('does not treat a corrupt or wrong-shaped connector ledger as empty',async t=>{
 const root=await inTemp(t);
 await fs.writeFile(path.join(root,'state.json'),'{"events":[]}');
 await assert.rejects(queueChatTurn(root,binding,turn),/Unrecognized/);
 assert.deepEqual(await fs.readdir(path.join(root,'queue')),[]);
});
test('exact existing connector consumes a real queue file, emits one EVENT, and persists it', {timeout:8000}, async t=>{
 const root=await inTemp(t);
 const q=await queueChatTurn(root,binding,turn);
 const outputs=await withPlatformConnector(root,{},async({collect,outputs})=>{
   const [e]=await collect(x=>x.id===q.scope.eventId);
   assert.equal(e.kind,'message.created');
   assert.equal(e.conversation.type,'p2p');
   assert.equal(e.reply_route.input.message_id,q.scope.messageId);
   assert.equal(e.content.text,turn.text);
   const after=await queueChatTurn(root,binding,turn);
   assert.equal(after.state,'handed-off');
   await assert.rejects(queueChatTurn(root,binding,{...turn,text:'different'}),/different content/);
   assert.deepEqual(await fs.readdir(path.join(root,'queue')),[]);
   return outputs;
 });
 assert.equal(outputs.filter(x=>x.id===q.scope.eventId).length,1);
});
test('staging reuses each quota-limited source without sharing between accounts or tenants',
 {skip:process.platform==='win32'?'private POSIX connector state is exercised on Linux':false}, async t=>{
 const root=await inTemp(t);
 const db=new DatabaseSync(path.join(root,'uploads.sqlite'));
 t.after(()=>db.close());
 const uploads=originalUploadStore(db,{ownerFiles:1,totalFiles:2});
 const A={accountId:1,spaceId:1}, B={accountId:1,spaceId:2}, C={accountId:2,spaceId:1};
 const bytes=Buffer.from('Identical text across two tenants');
 const sourceA=uploads.save(A,'report.txt',bytes), sourceB=uploads.save(B,'report.txt',bytes);
 assert.throws(()=>uploads.save(A,'another.txt',bytes),/capacity/i);
 assert.throws(()=>uploads.save(C,'another.txt',bytes),/capacity/i);
 const stage=async (owner,source,n,route)=>{
   const upload=uploads.read(owner,source.id);
   const file=parseTextAttachment({name:upload.filename,content:Buffer.from(upload.content).toString('base64')});
   const request={...turn,turnId:`attach-${n}`,attachmentId:source.id,attachmentName:file.name,capability:'file_'+randomUUID()};
   const result=await queueChatTurn(root,route,request,file);
   const saved=JSON.parse(await fs.readFile(path.join(root,'queue',result.scope.eventId+'.json'),'utf8'));
   assert.ok(!JSON.stringify(saved).includes(source.id),'the upstream envelope does not expose the upload ID');
   return saved.content.attachments[0];
 };
 const repeated=await Promise.all(Array.from({length:12},(_,n)=>stage(A,sourceA,n,binding)));
 assert.equal(new Set(repeated.map(x=>x.id)).size,12);
 assert.equal(new Set(repeated.map(x=>x.storage_key)).size,1);
 const another=await stage(B,sourceB,0,{...binding,tenantId:'test-tenant-b'});
 assert.notEqual(another.storage_key,repeated[0].storage_key);
 const copies=await fs.readdir(path.join(root,'attachments'));
 assert.deepEqual(copies.sort(),[repeated[0],another].map(x=>x.storage_key+'.txt').sort());
 for (const copy of copies) assert.deepEqual(await fs.readFile(path.join(root,'attachments',copy)),bytes);
 assert.deepEqual(Buffer.from(uploads.read(A,sourceA.id).content),bytes);
 assert.equal(uploads.read(B,sourceA.id),null);
});
test('chatTurnQueued reconciles queue file and ledger, absent only when definitively missing',async t=>{
 const root=await inTemp(t);
 // Nothing queued yet, and a queue path blocked by a regular file (#281
 // shape): both definitively absent, so undelivered may still be asserted.
 assert.equal(await chatTurnQueued(root,binding,turn),false);
 await fs.writeFile(path.join(root,'queue'),'blocked');
 assert.equal(await chatTurnQueued(root,binding,turn),false);
 await fs.rm(path.join(root,'queue'));
 const q=await queueChatTurn(root,binding,turn);
 assert.equal(await chatTurnQueued(root,binding,turn),true);
 // A different body under the same turn id is unknown, never absent.
 await assert.rejects(chatTurnQueued(root,binding,{...turn,text:'different'}),/delivery unknown/);
 // Connector consumed the file and recorded the envelope in its ledger.
 const envelope=JSON.parse(await fs.readFile(path.join(root,'queue',q.scope.eventId+'.json'),'utf8'));
 await fs.rm(path.join(root,'queue',q.scope.eventId+'.json'));
 await fs.writeFile(path.join(root,'state.json'),JSON.stringify({events:{[q.scope.eventId]:{envelope}}}));
 assert.equal(await chatTurnQueued(root,binding,turn),true);
 // Corrupt ledger state is unknown, not proof of non-delivery.
 await fs.writeFile(path.join(root,'state.json'),'{"events":[]}');
 await assert.rejects(chatTurnQueued(root,binding,turn),/delivery unknown/);
});
test('chatTurnQueued matches attachment turns by per-message capability',async t=>{
 const root=await inTemp(t);
 const file=parseTextAttachment({name:'note.txt',content:Buffer.from('hello').toString('base64')});
 const request={...turn,turnId:'attach-reconcile',attachmentId:'upload-1',attachmentName:file.name,capability:'file_'+randomUUID()};
 await queueChatTurn(root,binding,request,file);
 assert.equal(await chatTurnQueued(root,binding,request),true);
 await assert.rejects(chatTurnQueued(root,binding,{...request,capability:'file_'+randomUUID()}),/delivery unknown/);
});
