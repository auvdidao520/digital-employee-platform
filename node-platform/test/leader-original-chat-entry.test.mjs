import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { createOriginalChatEntry } from '../src/leader-chat/original-chat-entry.mjs';

const publicOrigin='http://platform.test:19081';
const app='/digital-employee-platform';
const chat=app+'/api/chat/leader';
const host=new URL(publicOrigin).host;
const listen=async s=>{await once(s.listen(0,'127.0.0.1'),'listening');return s.address().port;};
const stop=s=>new Promise(r=>{s.close(r);s.closeAllConnections();});
async function sample(t,enabled){
  const seen=[];
  function recording(service){
    return async(req,res)=>{
      const bytes=[];
      for await(const b of req)bytes.push(b);
      seen.push({service,method:req.method,url:req.url,body:Buffer.concat(bytes).toString(),
        origin:req.headers.origin,cookie:req.headers.cookie,host:req.headers.host});
      if(service==='java'&&req.url===app+'/login')res.setHeader('Set-Cookie','JSESSIONID=fixture; Path='+app+'; HttpOnly');
      if(service==='java'&&req.url===app+'/logout')res.setHeader('Location',app+'/login');
      res.writeHead(req.url===app+'/logout'?302:200,{'Content-Type':'application/json'}).end(JSON.stringify({service}));
    };
  }
  const java=createServer(recording('java')), node=recording('node'); let online=true;
  const javaPort=await listen(java);
  const edge=createOriginalChatEntry({javaPort,contextPath:app,publicOrigin,timeoutMs:800,chat:enabled?async(req,res)=>{if(!online)throw Error('unavailable'); return node(req,res);}:undefined});
  const port=await listen(edge);
  t.after(async()=>{for(const s of [edge,java])if(s.listening)await stop(s);});
  async function call(path,{method='GET',body,headers={}}={}){
    return new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,method,path,
        headers:{Host:host,...(body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}),...headers}},res=>{
          const chunks=[];
          res.on('data',x=>chunks.push(x));
          res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(Buffer.concat(chunks).toString())}));
       });
      req.once('error',reject);
      req.end(body);
    });
  }
  return {call,seen,goOffline:()=>{online=false;}};
}

test('one entry keeps Java login, logout, UI and work orders',async t=>{
  const p=await sample(t,true);
  const login=await p.call(app+'/login');
  assert.equal(login.body.service,'java');
  assert.match(login.headers['set-cookie'][0],/Path=\/digital-employee-platform/);
  assert.equal((await p.call(app+'/chat')).body.service,'java');
  assert.equal((await p.call(chat+'/work-orders',{method:'POST',body:'{}'})).body.service,'java');
  assert.equal((await p.call(chat+'/work-orders/2/evidence')).body.service,'java');
  assert.equal((await p.call(app+'/api/attachments')).body.service,'java');
  const logout=await p.call(app+'/logout');
  assert.equal(logout.status,302);
  assert.equal(logout.headers.location,app+'/login');
});
test('only canonical GET and POST chat reach Node with original browser session and Origin',async t=>{
  const p=await sample(t,true);
  const payload='{"text":"normal","requestId":"one"}';
  assert.equal((await p.call(chat)).body.service,'node');
  const headers={Cookie:'JSESSIONID=synthetic-test-cookie',Origin:publicOrigin};
  assert.equal((await p.call(chat,{method:'POST',body:payload,headers})).body.service,'node');
  assert.deepEqual(p.seen[1],{service:'node',method:'POST',url:chat,body:payload,
    host,origin:publicOrigin,cookie:headers.Cookie});
  assert.equal((await p.call(chat,{method:'DELETE'})).status,405);
  assert.equal((await p.call(chat+'?view=list')).status,400);
  assert.equal((await p.call(chat+'/')).status,400);
  assert.equal((await p.call(app+'/api/internal/original-app/session')).status,404);
  assert.equal(p.seen.length,2);
});
test('Node unavailable returns an explicit error, never sends the chat to Java',async t=>{
  const p=await sample(t,true);
  p.goOffline();
  const response=await p.call(chat,{method:'POST',body:'{}'});
  assert.equal(response.status,503);
  assert.equal(response.body.data,null);
  assert.equal(p.seen.length,0);
  assert.equal((await p.call(app+'/login')).status,200);
});
test('the draft route is opt-in and rejects requests sent to the wrong entrance',async t=>{
  const p=await sample(t,false);
  assert.equal((await p.call(chat)).body.service,'java');
  assert.equal((await p.call(chat,{headers:{Host:'other.test'}})).status,421);
  assert.equal(p.seen.length,1);
});
