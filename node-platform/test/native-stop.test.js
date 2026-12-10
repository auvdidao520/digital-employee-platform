import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyBoundStop } from "../../tools/dep-connector-poc/bound-stop-policy.mjs";
import { openStore } from "../src/store.js";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";

test("the native halt checks the original event, exact round and unread inputs before stopping",()=>{
  const binding=randomUUID(), key="1-"+randomUUID();
  const slot={binding,key,taskId:"t1",round:1};
  let round=2, unread=0, claimed=false, outcome, explicitStops=0;
  const manager={
    get:()=>({id:"t1",round}),
    db:{prepare:()=>({get:()=>claimed?{present:1}:undefined})},
    roundOf:()=>({origin_source:"dep",origin_event:"dep-task-"+key+"-a1",outcome}),
    isLive:()=>!outcome,
    unseen:()=>Array(unread).fill({}),
    stop(){explicitStops++;outcome="stopped";return this.get();}
  };
  assert.equal(applyBoundStop(manager,slot,binding),"wrong-round");
  round=1;
  unread=1;
  assert.equal(applyBoundStop(manager,slot,binding),"additional-inputs");
  unread=0;
  claimed=true;
  assert.equal(applyBoundStop(manager,slot,binding),"additional-inputs");
  claimed=false;
  assert.equal(applyBoundStop(manager,{...slot,key:"2-"+randomUUID()},binding),"wrong-round");
  assert.equal(applyBoundStop(manager,slot,randomUUID()),"binding-changed");
  assert.equal(explicitStops,0);
  assert.equal(applyBoundStop(manager,slot,binding),"stopped");
  assert.equal(applyBoundStop(manager,slot,binding),"observed-stopped");
  assert.equal(explicitStops,1);
});

test("web cancellation keeps the original owner and the selected return context",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"dep-web-stop-"));
  const store=openStore(join(dir,"platform.sqlite"));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const [a,b]=["owner-a","owner-b"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    assert.ok(store.registerMember(username,"employee","Worker "+index,"stop-"+index));
    return {principal:{spaceId:index+1,accountId:index+1,username,displayName:username},
      cookie:randomBytes(32).toString("base64url")};
  });
  const binding=randomUUID();
  const observed=[];
  let state="idle", expected, enabled=false;
  const bridge=createServer((req,res)=>{
    assert.equal(req.url,"/work-order-stop/"+expected);
    assert.equal(req.headers["x-dep-binding"],binding);
    if(!enabled) return res.writeHead(412,{"Content-Type":"application/json"}).end("{}");
    if(req.method==="POST"){
      observed.push(expected);
      if(state==="idle")state="requested";
    }
    res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({binding,key:expected,state}));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>bridge.close(resolve)));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"stop-0",port:bridge.address().port,
    expectedBinding:binding,token:randomUUID()+randomUUID()};
  const {intent}=store.recordDispatchIntent(1,{memberId:1,requestId:randomUUID(),title:"Actual work",instruction:"Safe fixture"},approval);
  expected=intent.attemptKey;
  const proof={intentId:intent.id,bindingGeneration:1,attemptKey:expected,bridgeBinding:binding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  const [{anchor}]=store.conversationsForSpace(1);
  const digests=new Map([a,b].map(owner=>[tokenDigest(owner.cookie),owner.principal]));
  let failLocalReceipt=false;
  const app=createPlatformServer({...store,principalForSession:digest=>digests.get(digest),
    recordDispatchTerminalObservation(...args) {
      if(failLocalReceipt) throw new Error("isolated receipt write failure");
      return store.recordDispatchTerminalObservation(...args);
    }
  },[approval],null,[],{nativeStopEnabled:true});
  await once(app.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const port=app.address().port,base="http://127.0.0.1:"+port;
  const form={anchor,triage:"unconfirmed"};
  const get=(path,owner=a)=>fetch(base+path,{headers:{Cookie:sessionCookieName(port)+"="+owner.cookie}});
  const attempt=(owner=a)=>fetch(base+"/tasks/stop/request",{
    method:"POST",headers:{Origin:base,Cookie:sessionCookieName(port)+"="+owner.cookie},body:new URLSearchParams(form)
  });
  const control="/tasks/stop?"+new URLSearchParams(form);
  const unsupported=await (await get(control)).text();
  assert.match(unsupported,/没有启用受约束的撤回/);
  assert.doesNotMatch(unsupported,/确认撤回原工单/);
  enabled=true;
  const ready=await (await get(control)).text();
  assert.match(ready,/确认撤回原工单/);
  assert.equal((await attempt(b)).status,404);
  assert.deepEqual(observed,[]);
  const pending=await attempt();
  assert.equal(pending.status,202);
  const page=await pending.text();
  assert.match(page,/已提交请求，原实例尚未确认停止/);
  assert.doesNotMatch(page,/撤回请求已停止/);
  assert.match(page,/triage=unconfirmed">返回原工单/);
  assert.deepEqual(store.dispatchTriageForSpace(1,"ended",[approval]).entries,[]);
  state="stopped";
  failLocalReceipt=true;
  const incomplete=await get(control);
  assert.equal(incomplete.status,503);
  assert.match(await incomplete.text(),/原实例已确认停止，但平台尚未保存回执/);
  assert.deepEqual(store.dispatchTriageForSpace(1,"ended",[approval]).entries,[]);
  failLocalReceipt=false;
  assert.match(await (await get(control)).text(),/撤回请求已停止原工单/);
  const stopped=store.dispatchTriageForSpace(1,"ended",[approval]).entries;
  assert.equal(stopped.length,1);
  assert.equal(stopped[0].anchor,anchor);
  assert.equal(stopped[0].state,"ended");
  assert.match(stopped[0].label,/已确认停止/);
  assert.deepEqual(store.dispatchTriageForSpace(2,"ended",[]).entries,[]);
  assert.equal(observed.length,1);
  state="already-ended";
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:1,reportId:1,
    summary:"Late report",draft:"Actual preserved result"}),"recorded");
  assert.match(await (await attempt()).text(),/原工单已结束/);
  assert.equal(observed.length,1);
  const end=await (await get("/tasks/detail?"+new URLSearchParams(form))).text();
  assert.match(end,/Actual preserved result/);
});
