import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { openStore } from "../src/store.js";
import { installBoundFollowupPolicy } from "../../tools/dep-connector-poc/bound-followup-policy.mjs";
import { createPlatformServer } from "../src/server.js";

test("follow-up queues once for the original instance and only accepts its new native round", {skip:process.platform!=="linux"}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),"dep-followup-"));
  const queue=join(dir,"dep-state","queue");
  mkdirSync(queue,{recursive:true});
  const store=openStore(join(dir,"platform.sqlite"));
  const token=randomBytes(32).toString("base64url"),binding=randomUUID();
  writeFileSync(join(dir,".dep-binding-id"),binding,{mode:0o600});
  const engine = createServer((request,response) => {
    assert.equal(request.url,"/health");
    response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({connectors:{dep:{running:true}}}));
  });
  await once(engine.listen(0,"127.0.0.1"),"listening");
  const free=createServer().listen(0,"127.0.0.1");
  await once(free,"listening");
  const bridgePort=free.address().port;
  await new Promise(resolve=>free.close(resolve));
  const owners=["fixture-alpha","fixture-bravo"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    assert.ok(store.registerMember(username,"employee","隔离员工","followup-"+index));
    return { principal:{spaceId:index+1,accountId:index+1,username,displayName:username},
      session:randomBytes(32).toString("base64url") };
  });
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"followup-0",port:bridgePort,expectedBinding:binding,token};
  const grants=[approval];
  const native=new DatabaseSync(join(dir,"superagent.sqlite3"));
  native.exec(`
    CREATE TABLE tasks (id TEXT, status TEXT, summary TEXT, question TEXT, draft TEXT, runtime TEXT,
      origin_source TEXT, origin_event TEXT, created_at_ms INTEGER);
    CREATE TABLE task_rounds (task_id TEXT, round INTEGER, origin_source TEXT, origin_event TEXT, ended_at_ms INTEGER, outcome TEXT);
    CREATE TABLE task_reports (id INTEGER, task_id TEXT, round INTEGER, state TEXT, summary TEXT, draft TEXT);
    CREATE TABLE task_report_deliveries (report_id INTEGER, while_working INTEGER, settled_by TEXT);
  `);
  function recordRound(task,round,event,reportId,draft,source="dep") {
    native.prepare("INSERT INTO task_rounds VALUES(?,?,?,?,1,'done')").run(task,round,source,event);
    native.prepare("INSERT INTO task_reports VALUES(?,?,?,'done','synthetic summary',?)").run(reportId,task,round,draft);
    native.prepare("INSERT INTO task_report_deliveries VALUES(?,0,NULL)").run(reportId);
  }
  function seed(title,nativeId,reportId) {
    const {intent}=store.recordDispatchIntent(1,{
      memberId:1,requestId:randomUUID(),title,instruction:"模型前一轮的真实输入"
    },approval);
    const proof={intentId:intent.id,bindingGeneration:1,attemptKey:intent.attemptKey,bridgeBinding:binding};
    assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
    assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:nativeId,round:1,
      reportId,summary:"synthetic summary",draft:"原报告"}),"recorded");
    const {anchor}=store.conversationsForSpace(1).find(row=>row.title===title);
    recordRound(nativeId,1,"dep-task-"+intent.attemptKey+"-a1",reportId,"原报告");
    return {anchor,key:intent.attemptKey};
  }
  const original=seed("原始工单","t1",1);
  const otherConversation=seed("另一个工单","t2",2);
  const child=spawn(process.execPath,[new URL("../../tools/dep-connector-poc/platform-bridge.mjs",import.meta.url).pathname],{
    env:{...process.env,DEP_ARTIFACT_WORKSPACE:"",DEP_RUNTIME_DATA:dir,DEP_BRIDGE_PORT:String(bridgePort),DEP_BRIDGE_TOKEN:token,
      DEP_ENGINE_URL:"http://127.0.0.1:"+engine.address().port},
    stdio:["ignore","ignore","pipe"]
  });
  let errors="";
  child.stderr.on("data",chunk=>errors+=chunk);
  const exited=once(child,"exit");
  t.after(async()=>{if(child.exitCode===null)child.kill();await exited;await new Promise(resolve=>engine.close(resolve));
    native.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const bridge="http://127.0.0.1:"+bridgePort;
  for(let i=0;;i++){
    const response=await fetch(bridge+"/health").catch(()=>null);
    if(response){assert.equal(response.status,401);break;}
    assert.ok(i<40 && child.exitCode===null,errors);
    await delay(20);
  }
  const users=new Map(owners.map(user=>[tokenDigest(user.session),user.principal]));
  const app=createPlatformServer({...store,principalForSession:digest=>users.get(digest)},grants);
  await once(app.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const port=app.address().port,base="http://127.0.0.1:"+port;
  const href=anchor=>"/tasks/followups?"+new URLSearchParams({anchor,history:"employee=1&q=fixture"});
  const post=(anchor,operation,input,user=owners[0])=>fetch(base+"/tasks/followups/action",{
    redirect:"manual",method:"POST",headers:{Origin:base,Cookie:sessionCookieName(port)+"="+user.session},
    body:new URLSearchParams({anchor,operation,history:"employee=1&q=fixture",...input})
  });
  const get=(path,user=owners[0])=>fetch(base+path,{headers:{Cookie:sessionCookieName(port)+"="+user.session}});
  const first={requestId:randomUUID(),instruction:"请继续解释前一轮的细节"};
  assert.equal((await post(original.anchor,"send",first,owners[1])).status,404);
  assert.deepEqual(readdirSync(queue),[]);
  const unsupported=await post(original.anchor,"send",first);
  assert.equal(unsupported.status,409);
  assert.match(await unsupported.text(),/没有启用受约束的续接能力/);
  assert.deepEqual(readdirSync(queue),[]);
  const FakeNative=class {create() {} route() {}};
  installBoundFollowupPolicy(FakeNative,join(dir,"dep-state"));
  const created=await post(original.anchor,"send",first);
  assert.equal(created.status,303);
  assert.equal(created.headers.get("Location"),href(original.anchor));
  const onceOnly=await post(original.anchor,"send",first);
  assert.equal(onceOnly.status,303);
  assert.equal((await post(original.anchor,"send",{...first,requestId:randomUUID()})).status,409);
  const name="dep-task-"+original.key+"-q1";
  assert.deepEqual(readdirSync(queue),[name+".json"]);
  const frame=JSON.parse(readFileSync(join(queue,name+".json"),"utf8"));
  assert.equal(frame.kind,"platform_task.followup");
  assert.equal(frame.subject.id,original.key);
  assert.equal(frame.content.title,"续接原工单 t1");
  assert.equal(frame.content.text,first.instruction);
  const pending=await get(href(original.anchor));
  assert.match(await pending.text(),/已入队，尚未核实续接/);
  const other=await get(href(otherConversation.anchor));
  assert.doesNotMatch(await other.text(),/请继续解释/);
  assert.equal((await post(original.anchor,"refresh",{seq:"1"})).status,200);
  recordRound("t1",2,name,3,"这是共享原上下文的结果");
  const checked=await post(original.anchor,"refresh",{seq:"1"});
  assert.equal(checked.status,303);
  const found=await (await get(checked.headers.get("Location"))).text();
  assert.match(found,/已保存原工单的本轮结果/);
  assert.match(found,/这是共享原上下文的结果/);
  assert.match(found,/history=[^"]+">返回原工单/);
  assert.equal((await post(original.anchor,"send",{requestId:randomUUID(),instruction:"第二条追问"})).status,303);
  assert.ok(readdirSync(queue).some(file=>file.endsWith("-q2.json")));
  recordRound("t9",1,"dep-task-"+original.key+"-q2",4,"这个错误工单的正文不能展示");
  assert.equal((await post(original.anchor,"refresh",{seq:"2"})).status,303);
  const mismatched=await (await get(href(original.anchor))).text();
  assert.match(mismatched,/无法证明属于原工单/);
  assert.doesNotMatch(mismatched,/这个错误工单的正文/);
  assert.equal((await post(otherConversation.anchor,"send",{requestId:randomUUID(),instruction:"要求严格下一轮"})).status,303);
  recordRound("t2",3,"dep-task-"+otherConversation.key+"-q1",5,"不能把第三轮当第二轮");
  assert.equal((await post(otherConversation.anchor,"refresh",{seq:"1"})).status,303);
  const skippedRound=await (await get(href(otherConversation.anchor))).text();
  assert.match(skippedRound,/无法证明属于原工单/);
  assert.doesNotMatch(skippedRound,/不能把第三轮当第二轮/);
  grants.splice(0);
  const count=readdirSync(queue).length;
  assert.equal((await post(otherConversation.anchor,"send",first)).status,409);
  assert.equal(readdirSync(queue).length,count);
});
