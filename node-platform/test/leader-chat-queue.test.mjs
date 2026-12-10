
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { withPlatformConnector } from '../test-support/leader-platform-connector.mjs';
import { queueChatTurn } from '../src/leader-chat/chat-queue.mjs';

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
