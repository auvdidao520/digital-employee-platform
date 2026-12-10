import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, realpath, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { chatTurnStore } from '../src/leader-chat/original-chat-api.mjs';
import { createOriginalSessionChatHandler } from '../src/leader-chat/original-session-chat.mjs';

const origin = 'https://dep.test.invalid';
const a = 'JSESSIONID=fixture-owner-a-1234';
const b = 'JSESSIONID=fixture-owner-b-5678';
const token = 'T'.repeat(43);
const contextPath = '/dep-test';
const one = {user:'保留的工单',assistant:'回报',status:'complete',active:false,
  assistantMarkdown:'回报',workOrder:{id:14,status:'待审核',note:'仅用于测试'}};
const reply = (res, status, data) => res.writeHead(status, {'Content-Type':'application/json'}).end(JSON.stringify(data));
const listen = async server => {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return server.address().port;
};
const close = server => new Promise(r => {server.close(r);server.closeAllConnections();});

async function fixture(t) {
  const tempRoot = await realpath(tmpdir());
  const dir = await mkdtemp(join(tempRoot, 'dep-session-chat-'));
  const db = new DatabaseSync(':memory:');
  const store = chatTurnStore(db);
  const ownerA = {accountId:10,spaceId:100};
  const ownerB = {accountId:20,spaceId:200};
  const cookies = new Map([[a,1],[b,2]]);
  const roles = new Set([10,20]);
  const entitled = new Set([1]);
  const observed = [];
  let deny = null;
  let revokeDuringHistory = false;
  let hugeHistory = false;
  let web;
  const java = createServer((req, res) => {
    const subject = cookies.get(req.headers.cookie);
    observed.push({url:req.url, method:req.method, subject, auth:req.headers.authorization,
      forwardsOtherCookie:req.headers.cookie?.includes('unrelated=')===true});
    const requestUrl = new URL(req.url, 'http://127.0.0.1');
    if (requestUrl.pathname === contextPath+'/api/internal/original-app/session') {
      if (!subject || req.headers.authorization !== 'Bearer '+token) return reply(res,404,{});
      return reply(res,200,{code:0,msg:'success',data:{subject}});
    }
    if (requestUrl.pathname === contextPath+'/api/chat/leader' && req.method === 'GET') {
      if (revokeDuringHistory) cookies.delete(a);
      if (deny === 'redirect') return res.writeHead(302, {Location:'/do-not-follow'}).end();
      if (deny === 'bad-shape') return reply(res,200,{code:0,data:{user:'not an array'}});
      if (deny === 'forbidden') return reply(res,403,{});
      if (!entitled.has(subject)) return reply(res,200,{code:1,msg:'当前账号没有对话权限',data:null});
      if (requestUrl.searchParams.get('access') === 'check') {
        return reply(res,200,{code:0,msg:'success',data:[]});
      }
      if (hugeHistory) {
        return reply(res,200,{code:0,msg:'success',data:[{...one,assistant:'x'.repeat(8*1024*1024)}]});
      }
      return reply(res,200,{code:0,msg:'success',data:subject===1?[one]:[]});
    }
    return reply(res,404,{});
  });
  t.after(async() => {
    if(web?.listening) await close(web);
    if(java.listening) await close(java);
    db.close();
    const checked = await realpath(dir);
    if(dirname(checked)!==tempRoot || !/^dep-session-chat-[a-zA-Z0-9]+$/.test(basename(checked))) {
      throw new Error('Unexpected temp directory');
    }
    await rm(checked,{recursive:true,force:true});
  });
  const javaPort = await listen(java);
  web = createServer(createOriginalSessionChatHandler({
    session:{javaPort,contextPath,token,pairs:[{legacySubject:1,...ownerA},{legacySubject:2,...ownerB}],
      readCurrentOwner: id => roles.has(id) ? (id===10?ownerA:ownerB) : null},
    expectedOrigin:origin,instance:'dep',stateDir:dir,nativeDb:join(dir,'not-used.sqlite'),store
  }));
  const port = await listen(web);
  async function ask(cookie, data) {
    const headers = { Cookie:cookie };
    if(data) Object.assign(headers,{Origin:origin,'Content-Type':'application/json'});
    const r = await fetch('http://127.0.0.1:'+port+'/api/chat/leader',{
      method:data?'POST':'GET',headers, ...(data?{body:JSON.stringify(data)}:{})
    });
    return {status:r.status,...await r.json()};
  }
  return {ask,ownerA,ownerB,dir,store,observed,roles,entitled,cookies,
    deny:v=>{deny=v;},revokeDuringHistory:()=>{revokeDuringHistory=true;},hugeHistory:()=>{hugeHistory=true;}};
}
const message={text:'请解释事件循环',requestId:'fixture-turn'};
test('unchanged Java envelope, verified cookie only, original work cards and native queue',async t=>{
  const f=await fixture(t);
  const mixed='unrelated=never-forward; '+a;
  assert.deepEqual(await f.ask(mixed),{status:200,code:0,msg:'success',data:[one]});
  assert.equal((await f.ask(mixed,message)).status,200);
  assert.equal(f.store.list(f.ownerA).length,1);
  assert.equal((await readdir(join(f.dir,'queue'))).length,1);
  assert.ok(f.observed.every(x=>x.method==='GET'&&x.subject===1&&!x.forwardsOtherCookie));
  assert.ok(f.observed.filter(x=>x.url.includes('/leader')).every(x=>x.auth==='Bearer '+token));
});
test('another valid login does not get Java leader access until explicitly entitled',async t=>{
  const f=await fixture(t);
  assert.equal((await f.ask(b,message)).status,503);
  assert.equal(f.store.list(f.ownerB).length,0);
  f.entitled.add(2);
  assert.deepEqual((await f.ask(b)).data,[]);
  assert.equal((await f.ask(b,message)).status,200);
  f.roles.delete(20);
  const revoked=await f.ask(b);
  assert.equal(revoked.status,401);
  assert.equal(revoked.msg,'请先登录');
  assert.equal(revoked.data,null);
});
test('ambiguous, revoked, or removed login fails closed before enqueue',async t=>{
  const f=await fixture(t);
  assert.equal((await f.ask(a+'; '+b,message)).status,401);
  assert.equal(f.observed.length,0);
  f.revokeDuringHistory();
  assert.equal((await f.ask(a,message)).status,401);
  assert.equal(f.store.list(f.ownerA).length,0);
  assert.equal((await f.ask(a)).status,401);
});
test('legacy denial, malformed response and redirects never queue or leak credentials',async t=>{
  const f=await fixture(t);
  for(const [mode,status] of [['redirect',401],['forbidden',403],['bad-shape',503]]){
    f.deny(mode);
    const r=await f.ask(a,message);
    assert.equal(r.status,status);
    assert.ok(r.msg);
    assert.equal(r.data,null);
  }
  assert.equal(f.store.list(f.ownerA).length,0);
  assert.ok(!f.observed.some(x=>x.url==='/do-not-follow'));
});

test('huge legacy history does not block sending and GET degrades with ordinary turns kept',async t=>{
  const f=await fixture(t);
  f.hugeHistory();
  assert.equal((await f.ask(a,message)).status,200);
  assert.equal(f.store.list(f.ownerA).length,1);
  assert.equal((await readdir(join(f.dir,'queue'))).length,1);
  assert.ok(f.observed.filter(x=>x.url.includes('/api/chat/leader'))
    .every(x=>x.url.includes('access=check')));
  const history=await f.ask(a);
  assert.equal(history.status,200);
  assert.ok(history.data.some(turn=>turn.user===message.text));
  assert.ok(history.data.some(turn=>String(turn.assistant).includes('旧工单记录')));
  assert.ok(!JSON.stringify(history.data).includes('x'.repeat(1024)));
});
