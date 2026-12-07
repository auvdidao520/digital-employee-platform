import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { conversationDispatch } from "../src/conversation-dispatch.js";
import { sessionCookieName,tokenDigest } from "../src/auth.js";

test("pause blocks new work to the exact employee but keeps that employee's old report visible",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const [a,b]=["alpha","bravo"].map((username,i)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:randomBytes(32).toString("base64url")};
  });
  assert.ok(store.registerMember(a.username,"employee","A worker","a-worker"));
  assert.ok(store.registerMember(b.username,"employee","B worker","b-worker"));
  assert.ok(store.registerMember(a.username,"leader","A leader","a-leader"));
  const expectedBinding=randomUUID(),sends=[];
  const worker=createServer(async(req,res)=>{
    if(req.url.startsWith("/work-order-results/")){
      const key=decodeURIComponent(req.url.split("/").at(-1));
      assert.equal(key,sends[0]);
      return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({key,binding:expectedBinding,
        result:{state:"result",taskId:"t1",round:1,reportId:1,summary:"Prior approved work",draft:"Work exists"}}));
    }
    assert.equal(req.url,"/work-orders");
    let body="";
    for await(const part of req)body+=part;
    const {key}=JSON.parse(body);sends.push(key);
    return res.writeHead(202,{"Content-Type":"application/json"}).end(JSON.stringify({key,binding:expectedBinding,queued:true}));
  });
  await once(worker.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>worker.close(resolve)));
  const approvals=[{spaceId:1,memberId:1,bindingKey:"a-worker",generation:1,port:worker.address().port,
    token:randomBytes(32).toString("base64url"),expectedBinding}];
  const dispatch=conversationDispatch(store,approvals);
  const record=await dispatch.submit(1,{memberId:1,requestId:randomUUID(),instruction:"Only old assignment"});
  assert.equal(record.state,"accepted");
  const sessions=new Map([a,b].map(user=>[tokenDigest(user.session),user]));
  const site=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},approvals,null,[],{dispatch});
  await once(site.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>site.close(resolve)));
  const port=site.address().port,base="http://127.0.0.1:"+port;
  function change(user,body) {
    return fetch(base+"/team/availability",{method:"POST",redirect:"manual",headers:{
      Cookie:sessionCookieName(port)+"="+user.session,Origin:base
    },body:new URLSearchParams(body)});
  }
  const pause={member:"1",generation:"1",action:"pause"};
  assert.equal((await change(a,{...pause,generation:"2"})).status,404);
  assert.equal((await change(b,pause)).status,404);
  assert.equal((await change(a,{...pause,member:"3"})).status,404);
  assert.equal((await change(a,pause)).status,303);
  assert.deepEqual(dispatch.employees(1),[]);
  assert.equal(dispatch.scheduleTarget(1,1),null);
  assert.equal((await dispatch.submit(1,{memberId:1,requestId:randomUUID(),instruction:"Must stay unsent"})).state,"target-unavailable");
  assert.equal((await dispatch.resume(1,record.anchor)).state,"target-unavailable");
  assert.equal(sends.length,1);
  assert.equal(await dispatch.refreshReport(1,record.anchor),"recorded");
  assert.equal(store.taskEvidenceForAnchor(1,record.anchor).report.summary,"Prior approved work");
  assert.equal(await dispatch.startFollowup(1,record.anchor,randomUUID(),"Must not start a new round"),"target-unavailable");
  const {id}=store.reservedDispatchForAnchor(1,record.anchor);
  assert.equal(store.reserveWorkFollowup(1,id,randomUUID(),"Direct write must also refuse a paused binding").state,"target-unavailable");
  assert.deepEqual(store.workFollowupsForSpace(1,id),[]);
  assert.equal((await change(a,{...pause,action:"resume"})).status,303);
  assert.equal(dispatch.employees(1).length,1);
  assert.equal((await dispatch.submit(1,{memberId:1,requestId:randomUUID(),instruction:"New approved work"})).state,"accepted");
  assert.equal(sends.length,2);
});
