import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

test("leader draft, owner approval and dependent execution keep exact scope and original work order", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const token = () => randomBytes(32).toString("base64url");
  const owners = ["alpha","bravo"].map((username,i) => {
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:token()};
  });
  for (const [username,role,name,key] of [
    ["alpha","leader","Leader A","leader-a"],["alpha","employee","First A","worker-a"],
    ["bravo","leader","Leader B","leader-b"],["bravo","employee","Private B","worker-b"],
    ["alpha","employee","Second A","worker-a2"]
  ]) assert.ok(store.registerMember(username,role,name,key));
  const ledgers = new Map(), sent = [], reports = new Map();
  let beforeReport = null;
  const bridge = createServer(async (req,res) => {
    const binding = req.headers["x-dep-binding"];
    assert.ok(ledgers.has(binding));
    if (req.method==="GET" && req.url.startsWith("/work-order-results/")) {
      const key=decodeURIComponent(req.url.slice("/work-order-results/".length));
      const found=reports.get(key);
      assert.equal(found?.binding,binding);
      if (beforeReport) await beforeReport();
      return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({key,binding,result:found.result}));
    }
    assert.equal(req.url,"/work-orders");
    let data = "";
    for await (const chunk of req) data += chunk;
    const payload = JSON.parse(data);
    sent.push({ binding,key:payload.key,instruction:payload.text });
    if (sent.length === 1) return res.writeHead(503).end();
    res.writeHead(202,{"Content-Type":"application/json"}).end(JSON.stringify({key:payload.key,binding,queued:true}));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  const approvals = [[1,2,"worker-a"],[2,4,"worker-b"],[1,5,"worker-a2"]].map(([spaceId,memberId,bindingKey]) => {
    const expectedBinding = randomUUID();
    ledgers.set(expectedBinding,memberId);
    return {spaceId,memberId,bindingKey,generation:1,port:bridge.address().port,token:token(),expectedBinding};
  });
  const [left,right] = owners;
  const sessions = new Map(owners.map(owner => [tokenDigest(owner.session),owner]));
  const [planA,planB] = [[1,1,"leader-a"],[2,3,"leader-b"]].map(([spaceId,memberId,bindingKey]) =>
    ({spaceId,memberId,bindingKey,generation:1,token:token()}));
  const readOnly = {...planA,token:token()};
  let allowA = true;
  let observedCheck = null;
  const app = { ...store, principalForSession:digest=>sessions.get(digest),
    leaderBindingForSpace(id) {
      const value = id===1 && !allowA ? null : store.leaderBindingForSpace(id);
      if (observedCheck && id===1) { const done = observedCheck; observedCheck = null; done(); }
      return value;
    }
  };
  assert.throws(() => createPlatformServer(app,approvals,null,[readOnly],{leaderPlanAccess:[readOnly]}), /单独令牌/);
  const server = createPlatformServer(app,approvals,null,[readOnly],{leaderPlanAccess:[planA,planB]});
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, base = "http://127.0.0.1:"+port;
  const plans="/team/leader/plans", api="/api/leader/plans";
  function browser(path, owner=left, body, origin=base) {
    return fetch(base+path,{redirect:"manual",method:body?"POST":"GET",
      headers:{Cookie:sessionCookieName(port)+"="+owner.session,...(body?{Origin:origin}:{})},
      body:body?new URLSearchParams(body):undefined});
  }
  function tools(path, grant, body, origin=base) {
    return fetch(base+path,{method:body?"POST":"GET",headers:{
      ...(grant?{Authorization:"Bearer "+grant.token}:{}),...(body?{Origin:origin,"Content-Type":"application/json"}:{})
    },body:body?JSON.stringify(body):undefined});
  }
  assert.match(await (await browser("/team/leader")).text(),/打开派工计划/);
  const newGoal = await browser(plans,left,{title:"Owner-only plan <safe>",budget:"2"});
  assert.equal(newGoal.status,303);
  const detail=newGoal.headers.get("location"), id=new URL(detail,base).searchParams.get("id");
  assert.doesNotMatch(await (await browser(detail)).text(),/<safe>/);
  assert.equal((await browser(detail,right)).status,404);
  const steps = [
    {id:"proof",employee:2,text:"Gather fixture evidence",dependsOn:[]},
    {id:"report",employee:5,text:"Summarize collected evidence",dependsOn:["proof"]}
  ];
  assert.equal((await tools(api,readOnly,{id,steps})).status,401);
  assert.equal((await tools(api,planB,{id,steps})).status,404);
  assert.equal((await tools(api,planA,{id,steps},"http://other.invalid")).status,403);
  assert.equal((await tools(api,planA,{id,steps:[{...steps[0],employee:4}]})).status,409);
  assert.deepEqual(await (await tools(api,planA,{id,steps})).json(),{state:"recorded",version:1});
  assert.deepEqual(await (await tools(api,planA,{id,steps:[{...steps[0],text:"Updated evidence scope"},steps[1]]})).json(),{state:"recorded",version:2});
  assert.equal((await browser(plans+"/approve",left,{id,version:"1"})).status,409);
  assert.equal((await browser(plans+"/approve",right,{id,version:"2"})).status,404);
  assert.equal((await browser(plans+"/dispatch",left,{id,step:"proof"})).status,404);
  assert.equal((await tools(api+"/dispatch",planA,{id,step:"proof"})).status,404);
  const firstCheck = new Promise(resolve=>{ observedCheck=resolve; });
  const approvalBody = new URLSearchParams({id,version:"2"}).toString();
  let request;
  const interruptedApproval = new Promise((resolve,reject)=>{
    request=httpRequest(base+plans+"/approve",{method:"POST",headers:{
      Cookie:sessionCookieName(port)+"="+left.session,Origin:base,
      "Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(approvalBody)
    }},res=>{res.resume();resolve(res.statusCode);});
    request.on("error",reject);
    request.write(approvalBody.slice(0,5));
  });
  await firstCheck;
  allowA=false;
  request.end(approvalBody.slice(5));
  assert.equal(await interruptedApproval,404);
  assert.equal(store.leaderGoalForSpace(1,id).approved,false);
  allowA=true;
  assert.equal((await browser(plans+"/approve",left,{id,version:"2"})).status,303);
  assert.equal((await tools(api,planA,{id,steps})).status,409);
  assert.equal((await browser(plans+"/dispatch",right,{id,step:"proof"})).status,404);
  assert.equal((await tools(api+"/dispatch",planB,{id,step:"proof"})).status,404);
  assert.equal((await tools(api+"/dispatch",planA,{id,step:"report"})).status,409);
  assert.equal((await tools(api+"/dispatch",readOnly,{id,step:"proof"})).status,401);
  assert.equal((await browser(plans+"/dispatch",left,{id,step:"report"})).status,409);
  assert.deepEqual(sent,[]);
  const first = await browser(plans+"/dispatch",left,{id,step:"proof"});
  assert.equal(first.status,409);
  assert.match(await first.text(),/未确认接收/);
  const retries = await Promise.all([
    browser(plans+"/dispatch",left,{id,step:"proof"}),browser(plans+"/dispatch",left,{id,step:"proof"})
  ]);
  assert.deepEqual(retries.map(reply=>reply.status),[303,303]);
  assert.deepEqual(sent,Array(2).fill({binding:approvals[0].expectedBinding,key:sent[0].key,instruction:"Updated evidence scope"}));
  assert.equal((await browser(plans+"/dispatch",left,{id,step:"report"})).status,409);
  assert.equal(sent.length,2);
  const state = store.leaderGoalForSpace(1,id);
  const path = "/tasks/detail?anchor="+state.steps[0].anchor+"&leaderGoal="+id;
  assert.match(await (await browser(path)).text(),/返回派工计划/);
  assert.equal((await browser(path,right)).status,404);
  reports.set(sent[0].key,{binding:approvals[0].expectedBinding,
    result:{state:"result",taskId:"t1",round:1,reportId:1,summary:"Verified first report",draft:"Fixture only"}});
  assert.equal((await tools(api+"/report",planB,{id,step:"proof"})).status,404);
  assert.equal((await tools(api+"/report",readOnly,{id,step:"proof"})).status,401);
  const [attempt] = sent[0].key.split("-");
  const proof = {intentId:Number(attempt),bindingGeneration:1,attemptKey:sent[0].key,bridgeBinding:approvals[0].expectedBinding};
  assert.ok(store.recordDispatchTerminalObservation(1,proof,"ended-without-result",Date.now()));
  assert.equal(store.leaderGoalForSpace(1,id).steps[0].state,"ended");
  let markReportStarted, finishReport;
  const startedReport = new Promise(resolve=>{markReportStarted=resolve;});
  const finishedReport = new Promise(resolve=>{finishReport=resolve;});
  beforeReport=async()=>{markReportStarted();await finishedReport;};
  const revoked=tools(api+"/report",planA,{id,step:"proof"});
  await startedReport;
  allowA=false;
  finishReport();
  assert.equal((await revoked).status,403);
  assert.equal(store.dispatchResultForSpace(1,proof.intentId),null);
  assert.equal(store.leaderGoalForSpace(1,id).steps[1].state,"blocked");
  allowA=true;
  beforeReport=null;
  assert.deepEqual(await (await tools(api+"/report",planA,{id,step:"proof"})).json(),{state:"reported"});
  const verified=(await (await tools(api+"?id="+id,planA)).json()).goal;
  assert.deepEqual(verified.steps[0].report,{taskId:"t1",round:1,reportId:1,summary:"Verified first report"});
  assert.equal(verified.steps[1].state,"ready");
  assert.deepEqual(await (await tools(api+"/dispatch",planA,{id,step:"report"})).json(),{state:"accepted"});
  assert.equal((await browser(plans+"/dispatch",left,{id,step:"report"})).status,303);
  assert.equal(sent.length,3);
  assert.equal(sent[2].binding,approvals[2].expectedBinding);
  assert.match(await (await browser(detail)).text(),/已核验报告/);
  const response = await (await tools(api+"?id="+id,planA)).text();
  assert.doesNotMatch(response,/expectedBinding|bindingKey|requestId|Fixture only/);
  allowA = false;
  assert.equal((await tools(api,planA)).status,403);
  assert.equal((await browser(detail)).status,404);
});

test("paused employee shows 员工暂停接单 without a dispatch button, resumes on the same plan, and a rebound employee keeps the binding refusal", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const token = () => randomBytes(32).toString("base64url");
  assert.ok(store.createAccount("owner","owner",{salt:randomBytes(16),hash:randomBytes(64)}));
  for (const [role,name,key] of [["leader","Leader","leader-key"],["employee","Paused","worker-key"],["employee","Rebound","rebound-key"]])
    assert.ok(store.registerMember("owner",role,name,key));
  const sent = [];
  const bridge = createServer(async (req,res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const payload = JSON.parse(data);
    sent.push({binding:req.headers["x-dep-binding"],key:payload.key,instruction:payload.text});
    res.writeHead(202,{"Content-Type":"application/json"})
      .end(JSON.stringify({key:payload.key,binding:req.headers["x-dep-binding"],queued:true}));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  const approvals = [[2,"worker-key"],[3,"rebound-key"]].map(([memberId,bindingKey]) =>
    ({spaceId:1,memberId,bindingKey,generation:1,port:bridge.address().port,token:token(),expectedBinding:randomUUID()}));
  const owner = {username:"owner",displayName:"owner",accountId:1,spaceId:1,session:token()};
  const app = { ...store, principalForSession:digest =>
    digest === tokenDigest(owner.session) ? owner : undefined };
  const grant = {spaceId:1,memberId:1,bindingKey:"leader-key",generation:1,token:token()};
  const server = createPlatformServer(app,approvals,null,[],{leaderPlanAccess:[grant]});
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, base = "http://127.0.0.1:"+port;
  const plans = "/team/leader/plans", api = "/api/leader/plans";
  const browser = (path, body) => fetch(base+path,{redirect:"manual",method:body?"POST":"GET",
    headers:{Cookie:sessionCookieName(port)+"="+owner.session,...(body?{Origin:base}:{})},
    body:body?new URLSearchParams(body):undefined});
  const tools = (path, body) => fetch(base+path,{method:"POST",
    headers:{Authorization:"Bearer "+grant.token,Origin:base,"Content-Type":"application/json"},
    body:JSON.stringify(body)});
  async function approvedPlan(employee, text) {
    const created = await browser(plans,{title:text,budget:"1"});
    assert.equal(created.status,303);
    const detail = created.headers.get("location"), id = new URL(detail,base).searchParams.get("id");
    assert.deepEqual(await (await tools(api,{id,steps:[{id:"only",employee,text,dependsOn:[]}]})).json(),
      {state:"recorded",version:1});
    assert.equal((await browser(plans+"/approve",{id,version:"1"})).status,303);
    return {detail,id};
  }
  const pausedPlan = await approvedPlan(2,"Paused step");
  const reboundPlan = await approvedPlan(3,"Rebound step");
  assert.ok(store.setMemberDispatchPaused({spaceId:1,accountId:1},2,1,true,Date.now()));
  assert.ok(store.setMemberDispatchPaused({spaceId:1,accountId:1},3,1,true,Date.now()));
  assert.ok(store.rotateEmployeeBinding("owner",3,1,"rebound-key-2"));
  // Paused, binding unchanged: accurate label, no dispatch button, no rebind hint.
  const pausedPage = await (await browser(pausedPlan.detail)).text();
  assert.match(pausedPage,/员工暂停接单/);
  assert.match(pausedPage,/恢复接单后即可派发，无需重新绑定/);
  assert.doesNotMatch(pausedPage,/派发这一步|待派工|原员工绑定不可用/);
  assert.equal(store.leaderGoalForSpace(1,pausedPlan.id).steps[0].state,"paused");
  const pausedPost = await browser(plans+"/dispatch",{id:pausedPlan.id,step:"only"});
  assert.equal(pausedPost.status,409);
  assert.match(await pausedPost.text(),/员工暂停接单，恢复接单后可派发这一步，未改派。/);
  const pausedTool = await tools(api+"/dispatch",{id:pausedPlan.id,step:"only"});
  assert.equal(pausedTool.status,409);
  assert.deepEqual(await pausedTool.json(),{state:"paused"});
  assert.deepEqual(sent,[]);
  // Binding actually changed (after a pause): original refusal, never reassigned.
  const reboundPage = await (await browser(reboundPlan.detail)).text();
  assert.doesNotMatch(reboundPage,/员工暂停接单/);
  const reboundPost = await browser(plans+"/dispatch",{id:reboundPlan.id,step:"only"});
  assert.equal(reboundPost.status,409);
  assert.match(await reboundPost.text(),/原员工绑定不可用，未改派。/);
  assert.deepEqual(sent,[]);
  // Resuming the same employee dispatches the original approved plan unchanged.
  assert.ok(store.setMemberDispatchPaused({spaceId:1,accountId:1},2,1,false,Date.now()));
  assert.match(await (await browser(pausedPlan.detail)).text(),/派发这一步/);
  assert.equal((await browser(plans+"/dispatch",{id:pausedPlan.id,step:"only"})).status,303);
  assert.equal(sent.length,1);
  assert.equal(sent[0].binding,approvals[0].expectedBinding);
  assert.equal(sent[0].instruction,"Paused step");
});
