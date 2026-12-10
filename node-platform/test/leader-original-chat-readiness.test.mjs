import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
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

test('queue write failure keeps body undelivered until same requestId recovers',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-undelivered-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const store=chatTurnStore(db);
  const origin='http://127.0.0.1:8090';
  let clock=1796880000000;
  // A regular file occupying the queue path makes queueChatTurn fail.
  await writeFile(join(base,'queue'),'blocked');
  const originalError=console.error;
  console.error=()=>{};
  t.after(()=>{console.error=originalError;});
  const service=createServer(createOriginalChatHandler({
    verifySession:async c=>c==='JSESSIONID=owner-local-test'?owner:null,
    legacyHistory: async()=>[], expectedOrigin:origin,
    instance:'dep', stateDir:base, nativeDb:join(base,'no-runtime.sqlite3'),
    store, ready:async()=>true, now:()=>clock,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-undelivered-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1'); await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port+'/api/chat/leader';
  const post=value=>fetch(endpoint,{method:'POST',
    headers:{Origin:origin,Cookie:'JSESSIONID=owner-local-test','Content-Type':'application/json'},
    body:JSON.stringify(value)});
  const history=async()=>(await (await fetch(endpoint,{headers:{Cookie:'JSESSIONID=owner-local-test'}})).json()).data;
  const msg={text:'队列写失败的消息',requestId:'undelivered-turn'};
  const failed=await post(msg);
  assert.equal(failed.status,503);
  assert.match((await failed.json()).msg,/原请求编号/);
  let [turn]=await history();
  assert.equal(turn.user,'队列写失败的消息');
  assert.equal(turn.status,'undelivered');
  assert.equal(turn.requestId,'undelivered-turn');
  assert.equal(turn.active,false);
  assert.equal(turn.assistantMarkdown,null);
  // Undelivered must never age into a reply timeout.
  clock+=60*60_000;
  [turn]=await history();
  assert.equal(turn.status,'undelivered');
  // Recovery with the original requestId queues exactly once.
  await rm(join(base,'queue'));
  assert.equal((await post(msg)).status,200);
  assert.equal((await readdir(join(base,'queue'))).length,1);
  [turn]=await history();
  assert.notEqual(turn.status,'undelivered');
  assert.equal(turn.requestId,undefined);
  assert.equal((await post(msg)).status,200);
  assert.equal((await readdir(join(base,'queue'))).length,1);
  assert.equal(store.list(owner).length,1);
  assert.equal(store.list(owner)[0].delivery,'queued');
});

test('receipt cache write failure does not hide replies verified in this read',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-cache-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const realStore=chatTurnStore(db);
  const receivedAt=1796880000000;
  // Both turns already reached the execution queue; only the reply differs.
  realStore.markQueued(owner,realStore.remember(owner,{turnId:'verified-turn',text:'已回复的问题',receivedAt}));
  realStore.markQueued(owner,realStore.remember(owner,{turnId:'waiting-turn',text:'还没回复的问题',receivedAt}));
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


test('undelivered history returns original attachment id only until delivered',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-undelivered-attachment-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const store=chatTurnStore(db);
  const attachmentId='11111111-1111-4111-8111-111111111111';
  const turn=store.remember(owner,{turnId:'undelivered-attachment',text:'带附件的问题',
    receivedAt:1796880000000,attachmentId,attachmentName:'原附件.txt'});
  const service=createServer(createOriginalChatHandler({
    verifySession:async()=>owner,legacyHistory:async()=>[],
    expectedOrigin:'http://127.0.0.1:8090',instance:'dep',stateDir:base,
    nativeDb:join(base,'no-runtime.sqlite3'),store,ready:async()=>true,now:()=>1796880000000,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-undelivered-attachment-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1');await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port+'/api/chat/leader';
  let [saved]=(await (await fetch(endpoint)).json()).data;
  assert.equal(saved.status,'undelivered');
  assert.equal(saved.requestId,'undelivered-attachment');
  assert.equal(saved.attachmentId,attachmentId);
  store.markQueued(owner,turn);
  [saved]=(await (await fetch(endpoint)).json()).data;
  assert.notEqual(saved.status,'undelivered');
  assert.equal(saved.requestId,undefined);
  assert.equal(saved.attachmentId,undefined);
});

test('queued turn whose delivery marker write fails is reconciled, never reported undelivered',async t=>{
  const root=await realpath(tmpdir());
  const base=await mkdtemp(join(root,'dep-leader-marker-'));
  const owner={accountId:1,spaceId:1};
  const db=new DatabaseSync(':memory:');
  const realStore=chatTurnStore(db);
  const receivedAt=1796880000000;
  // A turn that truly never reached the queue keeps #281 undelivered semantics.
  realStore.remember(owner,{turnId:'never-queued',text:'从未入队的消息',receivedAt});
  let markerFails=true;
  const store={...realStore,markQueued(...args){
    if(markerFails)throw new Error('delivery marker write failed');
    return realStore.markQueued(...args);
  }};
  const origin='http://127.0.0.1:8090';
  const logs=[];
  const originalError=console.error;
  console.error=(...args)=>logs.push(args);
  t.after(()=>{console.error=originalError;});
  const service=createServer(createOriginalChatHandler({
    verifySession:async c=>c==='JSESSIONID=owner-local-test'?owner:null,
    legacyHistory: async()=>[], expectedOrigin:origin,
    instance:'dep', stateDir:base, nativeDb:join(base,'no-runtime.sqlite3'),
    store, ready:async()=>true, now:()=>receivedAt,
  }));
  t.after(async()=>{
    await new Promise(resolve=>{service.close(resolve);service.closeAllConnections()});
    db.close();
    const target=await realpath(base);
    if(dirname(target)!==root||!/^dep-leader-marker-[A-Za-z0-9]+$/.test(basename(target)))throw new Error('Unexpected cleanup path');
    await rm(target,{recursive:true,force:true});
  });
  service.listen(0,'127.0.0.1'); await once(service,'listening');
  const endpoint='http://127.0.0.1:'+service.address().port+'/api/chat/leader';
  const post=value=>fetch(endpoint,{method:'POST',
    headers:{Origin:origin,Cookie:'JSESSIONID=owner-local-test','Content-Type':'application/json'},
    body:JSON.stringify(value)});
  const history=async()=>(await (await fetch(endpoint,{headers:{Cookie:'JSESSIONID=owner-local-test'}})).json()).data;
  const msg={text:'已入队但标记丢失的消息',requestId:'marker-lost-turn'};
  // The queue write succeeds; only the SQLite delivery marker fails. The send
  // must not be reported as failed/unsent once registration is confirmed.
  const sent=await post(msg);
  assert.equal(sent.status,200);
  assert.equal((await readdir(join(base,'queue'))).length,1);
  assert.equal(realStore.list(owner).find(turn=>turn.turnId==='marker-lost-turn').delivery,'undelivered');
  let [ghost,queued]=await history();
  assert.equal(ghost.status,'undelivered');
  assert.equal(ghost.requestId,'never-queued');
  assert.notEqual(queued.status,'undelivered');
  assert.equal(queued.requestId,undefined);
  // Queued is not replied: no fabricated assistant answer.
  assert.equal(queued.assistantMarkdown,null);
  assert.equal(queued.deliveryMarkerUnavailable,true);
  assert.ok(logs.some(args=>String(args[0]).includes('送达标记')));
  // Once the marker write recovers, reading history repairs the marker by
  // reconciling the original turn id against the execution queue.
  markerFails=false;
  [ghost,queued]=await history();
  assert.equal(ghost.status,'undelivered');
  assert.notEqual(queued.status,'undelivered');
  assert.equal(queued.deliveryMarkerUnavailable,undefined);
  assert.equal(realStore.list(owner).find(turn=>turn.turnId==='marker-lost-turn').delivery,'queued');
  // Retrying the original requestId never duplicates the queue entry.
  assert.equal((await post(msg)).status,200);
  assert.equal((await readdir(join(base,'queue'))).length,1);
  assert.equal(realStore.list(owner).length,2);
});
