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
