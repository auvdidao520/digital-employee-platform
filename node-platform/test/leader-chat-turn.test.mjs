
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChatTurn,exactChatReply} from '../src/leader-chat/chat-turn.mjs';
const b={instance:'dep',tenantId:'tenant-1',accountId:'user-1',conversationId:'thread-1'};
const q={turnId:'turn-1',text:'你好，解释事件循环。',receivedAt:1796841200000};
const valid=s=>({...s,state:'committed',final:true,action:'message.reply',replyId:'reply-1',
  content:{type:'markdown',text:'这是一条回复。'}});
test('ordinary messages are p2p events, not work orders',()=>{
 const {scope,event}=buildChatTurn(b,q);
 assert.equal(event.kind,'message.created');
 assert.equal(event.subject.type,'conversation');
 assert.equal(event.conversation.type,'p2p');
 assert.equal(event.content.text,q.text);
 assert.equal(event.reply_route.input.message_id,scope.messageId);
 assert.equal(event.reply_route.action,'message.reply');
 assert.equal(event.id,scope.eventId);
});
test('retry of a persisted turn has the same envelope and key',()=>{
 assert.deepEqual(buildChatTurn(b,q),buildChatTurn({...b},{...q}));
 const s=buildChatTurn(b,q).scope,n=buildChatTurn(b,{...q,turnId:'turn-2'}).scope;
 assert.equal(s.chatId,n.chatId);assert.notEqual(s.eventId,n.eventId);
});
test('same raw conversation and turn on different accounts or tenants do not share routes',()=>{
 const s=buildChatTurn(b,q).scope;
 for(const c of [{accountId:'user-2'},{tenantId:'tenant-2'},{instance:'dep-2'},{conversationId:'thread-2'}]){
   const o=buildChatTurn({...b,...c},q).scope;
   assert.notEqual(o.chatId,s.chatId);
   assert.notEqual(o.messageId,s.messageId);
 }
});
test('invalid identity, empty text, byte overflow, and missing time fail before submission',()=>{
 assert.throws(()=>buildChatTurn({...b,accountId:'../foreign'},q),/Invalid account/);
 for(const t of ['', ' ', '长'.repeat(6000)])assert.throws(()=>buildChatTurn(b,{...q,text:t}),/chat body/);
 assert.throws(()=>buildChatTurn(b,{...q,receivedAt:undefined}),/time/);
});
test('only the final exact committed Markdown reply is returned',()=>{
 const s=buildChatTurn(b,q).scope,r=valid(s);
 assert.equal(exactChatReply(s,undefined),null);
 assert.equal(exactChatReply(s,{state:'pending'}),null);
 assert.deepEqual(exactChatReply(s,r),{replyId:'reply-1',markdown:'这是一条回复。'});
 for(const o of [{final:false},{state:'queued'},{action:'message.send'},{content:{type:'file',text:'data'}},
   {chatId:'another'},{tenantId:'foreign'},{messageId:'earlier'},{eventId:'different'},{instance:'other'}]){
   assert.throws(()=>exactChatReply(s,{...r,...o}),/authorized turn/);
 }
});
test('receipt for a different turn or account cannot be substituted',()=>{
 const s=buildChatTurn(b,q).scope;
 for(const x of [buildChatTurn({...b,accountId:'different'},q),buildChatTurn(b,{...q,turnId:'later'})]){
   assert.throws(()=>exactChatReply(s,valid(x.scope)),/authorized turn/);
 }
});
