import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { chatTurnStore,createOriginalChatHandler } from '../src/leader-chat/original-chat-api.mjs';

test('offline refuses before storing; ready queues real wire envelope, not a work order or reply',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-readiness-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const store=chatTurnStore(db);
  let up=false;
  const origin='http://127.0.0.1:8090';
  const service=createServer(createOriginalChatHandler({
    verifySession:async c=>c==='JSESSIONID=owner-local-test'?owner:null,
    legacyHistory: async()=>[], expectedOrigin:origin,
    instance:'dep', stateDir:base, nativeDb:join(base,'no-runtime.sqlite3'),
    store, ready:async()=>up, now:()=>1796880000000,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-readiness-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1'); await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port+'/api/chat/leader';
  const ask=(source,value,cookie='JSESSIONID=owner-local-test')=>fetch(endpoint,{
    method:'POST',headers:{Origin:source,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(value),
  });
  const msg={text:'Who replies to the user?',requestId:'role-test'};
  assert.equal((await ask('http://127.0.0.1:8091',msg)).status,403);
  assert.equal((await ask(origin,msg,'JSESSIONID=not-owner')).status,401);
  assert.equal((await ask(origin,msg)).status,503);
  assert.deepEqual(store.list(owner),[]);
  assert.deepEqual(await readdir(base),[]);
  up=true;
  assert.equal((await ask(origin,msg)).status,200);
  assert.equal((await ask(origin,msg)).status,200);
  assert.equal((await ask(origin,{...msg,text:'Different body'})).status,409);
  assert.equal(store.list(owner).length,1);
  assert.equal((await readdir(join(base,'queue'))).length,1);
  const r=await fetch(endpoint,{headers:{Cookie:'JSESSIONID=owner-local-test'}});
  const turn=(await r.json()).data[0];
  assert.equal(turn.status,'reply_unavailable');
  assert.equal(turn.assistantMarkdown,null);
  assert.equal(turn.workOrder,null);
});


test('reply cache skips unchanged writes and clears a reply no longer in the native store',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    const store=chatTurnStore(db);
    const owner={accountId:1,spaceId:2};
    const row=store.remember(owner,{turnId:'cache-test',text:'self check',receivedAt:1});
    const scope={eventId:'event-a'};
    const one={replyId:'receipt',markdown:'first'};
    store.syncVerifiedReplies(owner,[row],[scope],[one]);
    assert.deepEqual({...store.savedReply(owner,row,scope)},one);
    store.syncVerifiedReplies(owner,[row],[scope],[one]);
    assert.equal(db.prepare('SELECT changes() n').get().n,0);
    store.syncVerifiedReplies(owner,[row],[scope],[{...one,markdown:'corrected'}]);
    assert.equal(store.savedReply(owner,row,scope).markdown,'corrected');
    store.syncVerifiedReplies(owner,[row],[scope],[null]);
    assert.equal(store.savedReply(owner,row,scope),null);
  } finally {db.close();}
});

test('receipt cache write failure does not hide replies verified in this read',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-cache-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const realStore=chatTurnStore(db);
  const receivedAt=1796880000000;
  realStore.remember(owner,{turnId:'verified-turn',text:'已回复的问题',receivedAt});
  realStore.remember(owner,{turnId:'waiting-turn',text:'还没回复的问题',receivedAt});
  const {buildChatTurn}=await import('../src/leader-chat/chat-turn.mjs');
  const {scope}=buildChatTurn({instance:'dep',tenantId:'1',accountId:'1',conversationId:'leader-home'},
    {turnId:'verified-turn',text:'已回复的问题',receivedAt});
  const nativePath=join(base,'native.sqlite3');
  const native=new DatabaseSync(nativePath);
  native.exec(`
    CREATE TABLE connector_events (seq INTEGER,connector_instance TEXT,tenant_key TEXT,chat_id TEXT,
      conv_key TEXT,event_id TEXT,message_id TEXT,kind TEXT,chat_type TEXT,sender_id TEXT);
    CREATE TABLE outbox (id INTEGER,inbound_seq INTEGER,connector TEXT,chat_id TEXT,conv_key TEXT,
      action TEXT,status TEXT,caller TEXT,remote_message_id TEXT,payload_json TEXT);
    CREATE TABLE cognition_journal (dedupe_key TEXT,kind TEXT,chat_id TEXT,status TEXT,
      message_id TEXT,runtime_token TEXT,detail_json TEXT);`);
  native.prepare('INSERT INTO connector_events VALUES (1,?,?,?,?,?,?,?,?,?)')
    .run(scope.instance,scope.tenantId,scope.chatId,'conv',scope.eventId,scope.messageId,'message.created','p2p','actor');
  native.prepare('INSERT INTO outbox VALUES (1,1,?,?,?,?,?,?,?,?)')
    .run(scope.instance,scope.chatId,'conv','message.reply','SENT','agent','reply-1',
      JSON.stringify({message_id:scope.messageId,content:{type:'markdown',text:'真实回复'}}));
  native.prepare('INSERT INTO cognition_journal VALUES (?,?,?,?,?,?,?)')
    .run('outbox:1','outbound',scope.chatId,'COMMITTED','reply-1','token',
      JSON.stringify({action:'message.reply',source:'dep',connectorInstance:'dep'}));
  native.close();
  const store={...realStore,syncVerifiedReplies(){throw new Error('cache read-only');}};
  const origin='http://127.0.0.1:8090';
  const logs=[];
  const originalError=console.error;
  console.error=(...args)=>logs.push(args);
  t.after(()=>{console.error=originalError;});
  const service=createServer(createOriginalChatHandler({
    verifySession:async c=>c==='JSESSIONID=owner-local-test'?owner:null,
    legacyHistory: async()=>[], expectedOrigin:origin,
    instance:'dep', stateDir:base, nativeDb:nativePath,
    store, ready:async()=>true, now:()=>receivedAt,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-cache-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1'); await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port+'/api/chat/leader';
  const r=await fetch(endpoint,{headers:{Cookie:'JSESSIONID=owner-local-test'}});
  assert.equal(r.status,200);
  const [verified,waiting]=(await r.json()).data;
  assert.equal(verified.status,'complete');
  assert.equal(verified.assistantMarkdown,'真实回复');
  assert.equal(verified.receiptCacheUnavailable,true);
  // A turn without a verified reply must not be upgraded by the cache fault.
  assert.equal(waiting.status,'pending');
  assert.equal(waiting.assistantMarkdown,null);
  assert.equal(waiting.receiptCacheUnavailable,true);
  assert.ok(logs.some(args=>String(args[0]).includes('回执缓存写入失败')));
});

test('invalid native source still fails closed when cache clearing also fails',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-cache-bad-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const realStore=chatTurnStore(db);
  realStore.remember(owner,{turnId:'turn-1',text:'问题',receivedAt:1796880000000});
  const nativePath=join(base,'native.sqlite3');
  const native=new DatabaseSync(nativePath);
  native.exec('CREATE TABLE connector_events (seq INTEGER)');
  native.close();
  const store={...realStore,syncVerifiedReplies(){throw new Error('cache read-only');}};
  const originalError=console.error;
  console.error=()=>{};
  t.after(()=>{console.error=originalError;});
  const service=createServer(createOriginalChatHandler({
    verifySession:async()=>owner, legacyHistory: async()=>[],
    expectedOrigin:'http://127.0.0.1:8090', instance:'dep', stateDir:base,
    nativeDb:nativePath, store, ready:async()=>true, now:()=>1796880000000,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-cache-bad-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1'); await once(service,'listening');
  const r=await fetch('http://127.0.0.1:'+service.address().port+'/api/chat/leader',
    {headers:{Cookie:'JSESSIONID=owner-local-test'}});
  assert.equal(r.status,503);
});
