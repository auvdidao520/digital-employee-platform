import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { conversationDispatch } from "../src/conversation-dispatch.js";
import { createScheduleRunner } from "../src/schedule-runner.js";
import { nextDaily, scheduleFields } from "../src/daily-schedules.js";
import { schedulesPage } from "../src/views.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

const before=Date.parse("2026-12-10T00:59:00Z");
const due=before+60_000;
const input={member:"1",time:"09:00",zone:"Asia/Shanghai",instruction:"Synthetic daily check"};
function dirFixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"dep-schedule-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,"p.sqlite");
}
function seed(store,n,port) {
  const username="user-"+n,bindingKey="worker-"+n;
  assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
  assert.ok(store.registerMember(username,"employee","Worker "+n,bindingKey));
  return { principal:{accountId:n,spaceId:n,username,displayName:username},
    session:randomBytes(32).toString("base64url"),
    approval:{spaceId:n,memberId:n,generation:1,bindingKey,port,
      expectedBinding:randomUUID(),token:randomUUID()+randomUUID()} };
}

test("daily slot snapshots the original target and a stable claim through restarts and pause", t=>{
  const file=dirFixture(t);
  let store=openStore(file);
  t.after(()=>store.close());
  const {approval}=seed(store,1,31000);
  assert.equal(nextDaily(540,"Asia/Shanghai",before),due);
  assert.equal(nextDaily(540,"Asia/Shanghai",due),due+86_400_000);
  assert.equal(scheduleFields({...input,time:"24:00"}),null);
  assert.equal(scheduleFields({...input,zone:"Europe/London"}),null);
  assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
  assert.equal(store.claimDailySchedule(before),null);
  const first=store.claimDailySchedule(due);
  assert.ok(first);
  assert.equal(store.claimDailySchedule(due),null);
  const secondConnection=openStore(file);
  try { assert.equal(secondConnection.claimDailySchedule(due+1),null); }
  finally {secondConnection.close();}
  assert.ok(store.setDailySchedulePaused(1,1,true,due));
  store.close();
  store=openStore(file);
  const recovered=store.claimDailySchedule(due+30_001);
  assert.equal(recovered.requestId,first.requestId);
  assert.equal(recovered.expectedBinding,approval.expectedBinding);
  assert.notEqual(recovered.leaseKey,first.leaseKey);
  assert.equal(store.finishDailySchedule(first,"rejected"),false);
  assert.equal(store.finishDailySchedule(recovered,"unconfirmed"),true);
  assert.equal(store.claimDailySchedule(due+86_400_000*2),null);
  assert.equal(store.dailySchedulesForSpace(1).runs.length,1);
  const restart=due+86_400_000*2;
  assert.ok(store.setDailySchedulePaused(1,1,false,restart));
  assert.equal(store.claimDailySchedule(restart),null);
  const missed=store.claimDailySchedule(restart+86_400_000*3);
  assert.ok(missed);
  assert.equal(store.dailySchedulesForSpace(1).runs.length,2);
  assert.equal(store.claimDailySchedule(restart+86_400_000*3),null);
});

test("editing an unchanged enabled schedule at its due time keeps the slot claimable",t=>{
  const scenario=(edit,expectedNextDue,claimable)=>{
    const store=openStore(dirFixture(t));
    try {
      const {approval}=seed(store,1,31001);
      assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
      assert.equal(store.dailySchedulesForSpace(1).plans[0].nextDue,due);
      // The slot is due but not yet claimed when the edit is saved.
      assert.equal(store.saveDailySchedule(1,1,edit,approval,due),"saved");
      assert.equal(store.dailySchedulesForSpace(1).plans[0].nextDue,expectedNextDue);
      const claim=store.claimDailySchedule(due);
      assert.equal(Boolean(claim),claimable);
      if (claim) {
        assert.equal(claim.instruction,input.instruction);
        assert.equal(store.claimDailySchedule(due),null,"the kept slot is claimed exactly once");
      }
    } finally { store.close(); }
  };
  scenario(input,due,true);
  // 01:00 UTC is the same daily trigger as 09:00 Asia/Shanghai.
  scenario({...input,time:"01:00",zone:"UTC"},due,true);
  // A real change still recomputes from now instead of keeping the due slot.
  scenario({...input,instruction:"Changed daily check"},due+86_400_000,false);
  scenario({...input,time:"08:59"},due+86_400_000-60_000,false);
});

test("scheduled UI isolates accounts and recorded execution uses the authorized original only", async t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const sent=[];
  let bridgeBinding;
  const listener=createServer(async(req,res)=>{
    assert.equal(req.url,"/work-orders");
    assert.equal(req.headers["x-dep-binding"],bridgeBinding);
    let body="";for await(const chunk of req)body+=chunk;
    const parsed=JSON.parse(body);
    sent.push(parsed);
    res.writeHead(202,{"Content-Type":"application/json"}).end(JSON.stringify({key:parsed.key,binding:bridgeBinding,queued:true}));
  });
  await once(listener.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>listener.close(resolve)));
  const [a,b]=[1,2].map(n=>seed(store,n,listener.address().port));
  bridgeBinding=a.approval.expectedBinding;
  const approvals=[a.approval,b.approval];
  let failReservation=false;
  const retryKeys=[];
  const dispatch=conversationDispatch({ ...store,
    recordDispatchIntent(...params) {
      retryKeys.push(params[1].requestId);
      if (failReservation) {
        failReservation=false;
        throw new Error("fixture dispatch reservation failure before bridge call");
      }
      return store.recordDispatchIntent(...params);
    }
  },approvals);
  let now=before;
  const errors=[];
  const runner=createScheduleRunner(store,dispatch,{clock:()=>now,log:{error:(...args)=>errors.push(args)}});
  const sessionDigests=new Map([a,b].map(x=>[tokenDigest(x.session),x.principal]));
  const website=createPlatformServer({...store,principalForSession:digest=>sessionDigests.get(digest)},approvals,null,[],{
    dispatch,schedulesEnabled:true,scheduleClock:()=>now
  });
  await once(website.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>website.close(resolve)));
  const port=website.address().port,base="http://127.0.0.1:"+port;
  function http(path, user=a, form) {
    return fetch(base+path,{redirect:"manual",method:form?"POST":"GET",
      headers:{Cookie:sessionCookieName(port)+"="+user.session,...(form?{Origin:base}:{})},
      body:form?new URLSearchParams(form):undefined});
  }
  const path="/tasks/schedules";
  assert.equal((await http(path,a,{...input,id:""})).status,303);
  assert.equal((await http(path,a,{...input,id:""})).status,409);
  assert.equal((await http(path,a,{...input,id:"",zone:"UTC",time:"01:00"})).status,409);
  assert.equal(store.dailySchedulesForSpace(1).plans.length,1);
  const first=await (await http(path)).text();
  assert.match(first,/下次触发：2026-12-10 09:00 北京时间/);
  assert.match(first,/Synthetic daily check/);
  assert.doesNotMatch(await (await http(path,b)).text(),/Synthetic daily check/);
  assert.equal((await http(path+"?edit=1",b)).status,404);
  assert.equal((await http(path,b,{...input,id:"1",member:"2"})).status,404);
  assert.equal((await http(path+"/pause",b,{id:"1",operation:"pause"})).status,404);
  assert.equal((await http(path+"/pause",a,{id:"1",operation:"pause"})).status,303);
  now=due;
  assert.equal(await runner.step(),false);
  assert.deepEqual(sent,[]);
  assert.equal((await http(path,a,{...input,id:"1",time:"09:01"})).status,303);
  assert.equal((await http(path+"/pause",a,{id:"1",operation:"resume"})).status,303);
  now+=60_000;
  failReservation=true;
  const race=await Promise.all([runner.step(),runner.step(),runner.step()]);
  assert.deepEqual(race,[true,true,true]);
  assert.equal(errors.length,1);
  assert.equal(sent.length,0);
  assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"triggered");
  assert.equal(await runner.step(),false);
  now+=30_001;
  assert.equal(await runner.step(),true);
  assert.equal(retryKeys.length,2);
  assert.equal(retryKeys[0],retryKeys[1]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].text,input.instruction);
  assert.equal(await runner.step(),false);
  const {anchor}=store.dailySchedulesForSpace(1).runs[0];
  assert.match(await (await http(path)).text(),/实例已接收/);
  const detail=await (await http("/tasks/detail?anchor="+anchor+"&schedule=runs")).text();
  assert.match(detail,/返回执行记录/);
  assert.doesNotMatch(await (await http(path,b)).text(),/实例已接收/);
  const record=store.reservedDispatchForAnchor(1,anchor);
  const proof={intentId:record.id,bindingGeneration:record.bindingGeneration,attemptKey:record.attemptKey,bridgeBinding};
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:1,reportId:1,summary:"Run proof",draft:"Transient fixture"}),"recorded");
  assert.match(await (await http(path)).text(),/已记录结果/);
  assert.equal(store.reviewTask(a.principal,anchor,"accepted","",now),"recorded");
  assert.match(await (await http(path)).text(),/已人工验收/);
  // Change the host's bridge marker without editing the existing plan.
  const drift=conversationDispatch(store,[{...a.approval,expectedBinding:randomUUID()},b.approval]);
  const resumed=createScheduleRunner(store,drift,{clock:()=>now});
  now+=86_400_000;
  assert.equal(await resumed.step(),true);
  assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"target-unavailable");
  assert.equal(sent.length,1);
});

test("resuming an employee skips missed slots and cannot revive an unsent lease",t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const {approval,principal}=seed(store,1,31900);
  assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
  assert.ok(store.setMemberDispatchPaused(principal,1,1,true,before+1));
  // The scheduler is offline for this whole missed slot.
  assert.ok(store.setMemberDispatchPaused(principal,1,1,false,due+1));
  assert.equal(store.dailySchedulesForSpace(1).plans[0].nextDue,due+86_400_000);
  assert.deepEqual(store.dailySchedulesForSpace(1).runs,[]);
  assert.equal(store.claimDailySchedule(due+1),null);
  const second=due+86_400_000;
  const one=store.claimDailySchedule(second);
  assert.ok(one);
  assert.ok(store.setMemberDispatchPaused(principal,1,1,true,second+1));
  assert.ok(store.setMemberDispatchPaused(principal,1,1,false,second+2));
  // Even a runner resuming the old lease cannot create an unsent work order.
  assert.equal(store.recordDispatchIntent(1,{memberId:1,title:"Fixture",instruction:one.instruction,
    requestId:one.requestId},approval).state,"target-unavailable");
  assert.equal(store.recordDispatchIntent(1,{memberId:1,title:"Fixture",instruction:one.instruction,
    requestId:one.requestId},approval,{id:one.id,key:one.leaseKey,now:second+3}).state,"lease-stale");
  assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"target-unavailable");
  assert.equal(store.claimDailySchedule(second+30_001),null);
  const third=second+86_400_000;
  const two=store.claimDailySchedule(third);
  const existing={memberId:1,title:"Fixture",instruction:two.instruction,requestId:two.requestId};
  assert.equal(store.recordDispatchIntent(1,existing,approval,{id:two.id,key:two.leaseKey,now:third}).state,"recorded");
  const recovered=store.claimDailySchedule(third+30_001);
  assert.equal(recovered.requestId,two.requestId);
  assert.notEqual(recovered.leaseKey,two.leaseKey);
  assert.ok(store.setMemberDispatchPaused(principal,1,1,true,third+30_002));
  assert.ok(store.setMemberDispatchPaused(principal,1,1,false,third+30_003));
  const preserved=store.dailySchedulesForSpace(1).runs[0];
  assert.equal(preserved.status,"unconfirmed");
  assert.equal(typeof preserved.anchor,"string","a possibly issued run keeps its original work order");
  assert.equal(store.claimDailySchedule(third+60_002),null);
  assert.equal(store.recordDispatchIntent(1,existing,approval,{id:recovered.id,key:recovered.leaseKey,now:third+30_004}).state,"lease-stale");
  assert.equal(store.recordDispatchIntent(1,existing,approval).state,"already-recorded","manual retry can still use the original work order");
});

test("schedule run history shows the verified terminal observation, not only accepted",t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const {approval,principal}=seed(store,1,31901);
  assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
  const claim=store.claimDailySchedule(due);
  assert.ok(claim);
  const {intent}=store.recordDispatchIntent(1,{memberId:1,title:"Fixture",instruction:claim.instruction,
    requestId:claim.requestId},approval,{id:claim.id,key:claim.leaseKey,now:due});
  const proof={intentId:intent.id,bindingGeneration:intent.bindingGeneration,
    attemptKey:intent.attemptKey,bridgeBinding:approval.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"accepted",
    "a stop that is not yet verified must not read as stopped");
  assert.equal(store.recordDispatchTerminalObservation(1,proof,"stopped",due+1000),true);
  const run=store.dailySchedulesForSpace(1).runs[0];
  assert.equal(run.status,"stopped");
  const render=status=>schedulesPage(principal,{employees:[],plans:[],runs:[{...run,status}]},
    {edit:null,message:null,schedulesEnabled:true});
  assert.match(render(run.status),/原实例已确认停止/);
  assert.match(render("handed-back"),/原实例确认退回任务/);
  assert.match(render("ended-without-result"),/原实例已结束，未给出成功报告/);
});

test("schedule run history shows a returned owner review, not only reported",t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const {approval,principal}=seed(store,1,31902);
  assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
  const claim=store.claimDailySchedule(due);
  assert.ok(claim);
  const {intent}=store.recordDispatchIntent(1,{memberId:1,title:"Fixture",instruction:claim.instruction,
    requestId:claim.requestId},approval,{id:claim.id,key:claim.leaseKey,now:due});
  const proof={intentId:intent.id,bindingGeneration:intent.bindingGeneration,
    attemptKey:intent.attemptKey,bridgeBinding:approval.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:1,reportId:1,
    summary:"Run proof",draft:"Transient fixture"}),"recorded");
  const reported=store.dailySchedulesForSpace(1).runs[0];
  assert.equal(reported.status,"reported","an unreviewed report still reads as recorded");
  assert.equal(store.reviewTask(principal,reported.anchor,"returned","待补来源",due+1000),"recorded");
  const run=store.dailySchedulesForSpace(1).runs[0];
  assert.equal(run.status,"owner-returned");
  const page=schedulesPage(principal,{employees:[],plans:[],runs:[run]},
    {edit:null,message:null,schedulesEnabled:true});
  assert.match(page,/已退回，未重新派工/);
  assert.match(page,new RegExp("/tasks/detail\\?anchor="+run.anchor));
});

test("run history distinguishes planned and actual trigger times for a catch-up run",t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const {approval,principal}=seed(store,1,31903);
  assert.equal(store.saveDailySchedule(1,null,input,approval,before),"saved");
  // Downtime spans the 09:00 Beijing slot; the runner recovers at 12:00
  // Beijing and catches up once, keeping the original due slot.
  const recovered=due+3*3_600_000;
  assert.ok(store.claimDailySchedule(recovered));
  const run=store.dailySchedulesForSpace(1).runs[0];
  assert.equal(run.due,due);
  assert.equal(run.triggeredAt,recovered);
  const page=schedulesPage(principal,{employees:[],plans:[],runs:[run]},
    {edit:null,message:null,schedulesEnabled:true});
  assert.match(page,/计划触发 2026-12-10 09:00 北京时间 · 实际触发 2026-12-10 12:00 北京时间（补跑）/);
  assert.doesNotMatch(page,/01:00 UTC/);
  // An on-time trigger shows both labels with the same time and no 补跑 mark.
  const onTime=schedulesPage(principal,{employees:[],plans:[],
    runs:[{...run,triggeredAt:due+1000}]},{edit:null,message:null,schedulesEnabled:true});
  assert.match(onTime,/计划触发 2026-12-10 09:00 北京时间 · 实际触发 2026-12-10 09:00 北京时间 ·/);
  assert.doesNotMatch(onTime,/补跑/);
});

test("resuming a schedule whose original instance was rebound is refused until explicitly re-saved", async t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const a=seed(store,1,31002);
  const dispatch=conversationDispatch(store,[a.approval]);
  const sessionDigests=new Map([[tokenDigest(a.session),a.principal]]);
  const website=createPlatformServer({...store,principalForSession:digest=>sessionDigests.get(digest)},
    [a.approval],null,[],{dispatch,schedulesEnabled:true,scheduleClock:()=>before});
  await once(website.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>website.close(resolve)));
  const port=website.address().port,base="http://127.0.0.1:"+port;
  const http=(path,form)=>fetch(base+path,{redirect:"manual",method:form?"POST":"GET",
    headers:{Cookie:sessionCookieName(port)+"="+a.session,...(form?{Origin:base}:{})},
    body:form?new URLSearchParams(form):undefined});
  const path="/tasks/schedules";
  assert.equal((await http(path,{...input,id:""})).status,303);
  assert.equal((await http(path+"/pause",{id:"1",operation:"pause"})).status,303);
  // The host replaces the original instance's binding marker while paused;
  // the plan itself is not edited, so it still points at the old instance.
  a.approval.expectedBinding=randomUUID();
  const refused=await http(path+"/pause",{id:"1",operation:"resume"});
  assert.equal(refused.status,409,"resume must not report success for a rebound original instance");
  assert.match(await refused.text(),/原执行实例已不可用/);
  assert.equal(store.dailySchedulesForSpace(1).plans[0].paused,1,"the plan stays paused");
  const blocked=await (await http(path)).text();
  assert.match(blocked,/原实例不可用，未改派/);
  assert.doesNotMatch(blocked,/下次触发/);
  // Explicitly editing and saving adopts the new approved target; only then
  // may the plan resume, now bound to that new instance.
  assert.equal((await http(path,{...input,id:"1"})).status,303);
  assert.equal((await http(path+"/pause",{id:"1",operation:"resume"})).status,303);
  assert.equal(store.dailySchedulesForSpace(1).plans[0].paused,0);
  assert.match(await (await http(path)).text(),/下次触发：2026-12-10 09:00 北京时间/);
});

test("a slow scheduled dispatch does not block another employee's due plan registration", async t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const a=seed(store,1,31003), b=seed(store,2,31004);
  assert.equal(store.saveDailySchedule(1,null,input,a.approval,before),"saved");
  assert.equal(store.saveDailySchedule(2,null,{...input,member:"2"},b.approval,before),"saved");
  let releaseSlow;
  const slowGate=new Promise(resolve=>{releaseSlow=resolve;});
  const submitted=[];
  const dispatch={ async submit(spaceId,order,original,lease) {
    submitted.push({spaceId,requestId:order.requestId,memberId:order.memberId,
      expectedBinding:original.expectedBinding,leaseId:lease.id});
    if (spaceId===1) await slowGate;
    return {state:"accepted",anchor:"dispatch-"+"x".repeat(43)};
  } };
  const runner=createScheduleRunner(store,dispatch,{clock:()=>due,log:{error:()=>{}}});
  const firstTick=runner.step();
  try {
    // Give the fast dispatch every chance to settle while the slow original
    // instance still has not answered.
    for (let i=0;i<50 && store.dailySchedulesForSpace(2).runs[0]?.status!=="accepted";i++)
      await new Promise(resolve=>setImmediate(resolve));
    const other=store.dailySchedulesForSpace(2);
    assert.equal(other.runs.length,1,"the other employee's due slot is registered");
    assert.equal(other.runs[0].status,"accepted","and dispatched without waiting for the slow one");
    assert.equal(other.plans[0].nextDue,due+86_400_000,"its next due time advanced past the slot");
    assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"triggered","the slow run is still in flight");
    const sentToOther=submitted.filter(x=>x.spaceId===2);
    assert.equal(sentToOther.length,1);
    assert.equal(sentToOther[0].memberId,2);
    assert.equal(sentToOther[0].expectedBinding,b.approval.expectedBinding,"original binding preserved");
  } finally {
    releaseSlow();
  }
  assert.equal(await firstTick,true);
  assert.equal(store.dailySchedulesForSpace(1).runs[0].status,"accepted");
  assert.equal(submitted.length,2,"each due slot dispatched exactly once");
  assert.notEqual(submitted[0].requestId,submitted[1].requestId,"distinct idempotency keys per slot");
  assert.equal(await runner.step(),false);
});

test("due plans register even when the outbound concurrency cap is full", async t=>{
  const store=openStore(dirFixture(t));
  t.after(()=>store.close());
  const seeded=[1,2,3].map(n=>seed(store,n,31010+n));
  for (const [index,x] of seeded.entries())
    assert.equal(store.saveDailySchedule(index+1,null,{...input,member:String(index+1)},x.approval,before),"saved");
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const submitted=[];
  const dispatch={ async submit(spaceId) {
    submitted.push(spaceId);
    await gate;
    return {state:"accepted",anchor:"dispatch-"+"y".repeat(43)};
  } };
  const runner=createScheduleRunner(store,dispatch,{clock:()=>due,maxConcurrent:2,log:{error:()=>{}}});
  const firstTick=runner.step();
  try {
    for (let i=0;i<50 && submitted.length<2;i++)
      await new Promise(resolve=>setImmediate(resolve));
    assert.equal(submitted.length,2,"outbound dispatch stays within the cap");
    const third=store.dailySchedulesForSpace(3);
    assert.equal(third.runs.length,1,"the third due slot is still registered");
    assert.equal(third.runs[0].status,"triggered");
    assert.equal(third.plans[0].nextDue,due+86_400_000);
  } finally {
    release();
  }
  assert.equal(await firstTick,true);
  assert.equal(await runner.step(),true,"the queued slot dispatches once a slot frees");
  assert.deepEqual([...submitted].sort(),[1,2,3]);
  assert.equal(store.dailySchedulesForSpace(3).runs[0].status,"accepted");
});
