import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installBoundStopPolicy } from "../bound-stop-policy.mjs";
import { installBoundFollowupPolicy } from "../bound-followup-policy.mjs";
import { FakeDaemon } from "./fake-daemon.mjs";
import { readVikaFollowup, readVikaRoundResult, readVikaStop, submitVikaFollowup } from "../../../node-platform/src/vika-work-order.js";
import { submitVikaWorkOrder } from "../../../node-platform/src/vika-submit-order.js";

const upstream=resolve(process.argv[2] || "");
const [{TaskManager},{MessageInbox},{executeTasksCommand}]=await Promise.all(["tasks.mjs","inbox.mjs","task-commands.mjs"].map(file=>
  import(pathToFileURL(join(upstream,"packages/daemon/src",file)))));
const dir=mkdtempSync(join(tmpdir(),"dep-real-followup-")),workspace=join(dir,"work"),stateDir=join(dir,"dep-state");
mkdirSync(workspace,{recursive:true});
const db=new DatabaseSync(join(dir,"superagent.sqlite3"));
db.exec(`CREATE TABLE connector_events (seq INTEGER PRIMARY KEY,message_id TEXT);
         CREATE TABLE outbox (id INTEGER PRIMARY KEY,inbound_seq INTEGER,remote_message_id TEXT);`);
const turns=[];
const executor={start({task,prompt,authority}){
  let finish;
  const done=new Promise(resolve=>{finish=resolve;});
  turns.push({task,prompt,authority,finish});
  return {done,stop:()=>finish({error:"stopped"})};
}};
const inbox=new MessageInbox({db,runtime:{snapshot:()=>({work:{turnInProgress:true}})}});
const manager=new TaskManager({
  db,config:{workspace},executor,inbox,
  lineFor:row=>row.content
});
installBoundFollowupPolicy(TaskManager,stateDir);
installBoundStopPolicy(TaskManager,stateDir);
manager.restore();
const connector=new FakeDaemon({stateDir,env:{DEP_REEMIT_MS:"0"}}).start();
const health=createServer((req,res)=>res.writeHead(200,{"Content-Type":"application/json"})
  .end(JSON.stringify({connectors:{dep:{running:true}}})));
let child;
try {
  await connector.request("spec");await connector.request("check");await connector.request("start");
  await once(health.listen(0,"127.0.0.1"),"listening");
  const free=createServer().listen(0,"127.0.0.1");
  await once(free,"listening");
  const port=free.address().port;
  await new Promise(resolve=>free.close(resolve));
  const token=randomUUID()+randomUUID(),binding=randomUUID();
  writeFileSync(join(dir,".dep-binding-id"),binding,{mode:0o600});
  child=spawn(process.execPath,[fileURLToPath(new URL("../platform-bridge.mjs",import.meta.url))],{
    env:{...process.env,DEP_RUNTIME_DATA:dir,DEP_ARTIFACT_WORKSPACE:"",DEP_BRIDGE_PORT:String(port),DEP_BRIDGE_TOKEN:token,
      DEP_ENGINE_URL:"http://127.0.0.1:"+health.address().port},
    stdio:["ignore","ignore","inherit"]
  });
  for(let i=0;;i++){
    const response=await fetch("http://127.0.0.1:"+port+"/health").catch(()=>null);
    if(response){assert.equal(response.status,401);break;}
    assert.ok(i<50 && child.exitCode===null);
    await delay(25);
  }
  const target={port,token,expectedBinding:binding};
  let inputSeq=0;
  function row(frame) {
    const seq=++inputSeq;
    db.prepare("INSERT INTO connector_events VALUES (?,?)").run(seq,frame.reply_route.input.message_id);
    return {seq,event_id:frame.id,connector_instance:frame.instance,source:"dep",scope_key:"dep:fixture",
      chat_id:"oc_dep_fixture",thread_id:"omt_dep_fixture",message_id:frame.reply_route.input.message_id,
      chat_type:"group",sender_id:"dep:space-owner",content:frame.content.text};
  }
  const key="1-"+randomUUID(),different="2-"+randomUUID();
  assert.equal((await submitVikaWorkOrder(target,{key,title:"Initial task",text:"Independent context-A request"})).state,"accepted");
  const first=await connector.waitForEvent(event=>event.id==="dep-task-"+key+"-a1");
  const parent=manager.create({rows:[row(first)],title:"Initial task",requester:"fixture",runtime:"pi"});
  const folder=parent.workdir;
  writeFileSync(join(folder,"context.txt"),"THE ORIGINAL CONTEXT");
  manager.report(parent.id,{state:"done",summary:"old report",draft:"My first result"});
  turns[0].finish({nativeSession:"dep-native-session-a",text:""});
  for(let i=0;manager.get(parent.id).status!=="done";i++){
    assert.ok(i<40);await delay(20);
  }
  const prior=await readVikaRoundResult(target,key);
  assert.equal(prior.state,"result");
  assert.equal(prior.taskId,parent.id);
  assert.equal(prior.round,1);
  assert.equal((await submitVikaWorkOrder(target,{key:different,title:"Unrelated work",text:"Independent context-B request"})).state,"accepted");
  const isolated=await connector.waitForEvent(event=>event.id==="dep-task-"+different+"-a1");
  const sibling=manager.create({rows:[row(isolated)],title:"Unrelated work",requester:"fixture",runtime:"pi"});
  assert.notEqual(sibling.id,parent.id);

  const request={seq:1,baseSeq:0,taskId:prior.taskId,baseRound:prior.round,baseReport:prior.reportId,
    instruction:"Continue using the original context-A file"};
  assert.equal((await submitVikaFollowup(target,key,request)).state,"queued");
  assert.equal((await submitVikaFollowup(target,key,request)).state,"queued");
  const followup=await connector.waitForEvent(event=>event.id==="dep-task-"+key+"-q1");
  assert.equal(followup.subject.id,key);
  assert.equal(followup.content.title,"续接原工单 "+parent.id);
  assert.equal((await readVikaFollowup(target,key,request)).state,"not-observed");
  const bound=row(followup);
  assert.throws(()=>manager.create({rows:[bound],title:"Wrong new task",runtime:"pi"}),{code:"bound_followup_mismatch"});
  assert.throws(()=>manager.route(sibling.id,[bound],"owner"),{code:"bound_followup_mismatch"});
  assert.throws(()=>manager.route(parent.id,[bound],"context"),{code:"bound_followup_mismatch"});
  const ordinary={...bound,event_id:"another-accepted-input",content:"Distinct user request"};
  assert.throws(()=>manager.route(parent.id,[ordinary,bound],"owner"),{code:"bound_followup_mismatch"});
  assert.throws(()=>manager.route(parent.id,[bound,ordinary],"owner"),{code:"bound_followup_mismatch"});
  const routed=manager.route(parent.id,[bound],"owner",{requester:"fixture"});
  assert.equal(routed.id,parent.id);
  assert.equal(routed.round,2);
  assert.equal(routed.workdir,folder);
  assert.equal(readFileSync(join(routed.workdir,"context.txt"),"utf8"),"THE ORIGINAL CONTEXT");
  const resumed=turns.find(turn=>turn.task.id===parent.id && turn.task.round===2);
  assert.ok(resumed);
  assert.match(resumed.prompt,/Continue using the original context-A file/);
  assert.equal(resumed.task.native_session,"dep-native-session-a");
  assert.equal(manager.get(sibling.id).round,1);
  assert.throws(()=>manager.route(parent.id,[bound],"owner"),{code:"bound_followup_mismatch"});
  manager.report(parent.id,{state:"done",summary:"same task follow-up",draft:"Reused original context A"});
  resumed.finish({nativeSession:"dep-native-session-a",text:""});
  for(let i=0;manager.get(parent.id).status!=="done";i++){
    assert.ok(i<40);await delay(20);
  }
  const result=await readVikaFollowup(target,key,request);
  assert.equal(result.state,"result");
  assert.equal(result.taskId,parent.id);
  assert.equal(result.round,2);
  assert.equal(result.draft,"Reused original context A");
  assert.equal(connector.events.filter(event=>event.id===followup.id).length,1);
  const command={name:"tasks",arg:"stop "+sibling.id};
  const scope={event:{chatType:"p2p",senderType:"user"},tasks:manager};
  assert.equal(executeTasksCommand(command,{...scope,connectors:{isOwner:()=>false}}).ok,false);
  assert.equal(manager.get(sibling.id).status,"running");
  assert.equal((await readVikaStop(target,key,true)).state,"wrong-round");
  assert.equal((await readVikaStop(target,different)).state,"idle");
  assert.equal((await readVikaStop(target,different,true)).state,"requested");
  let stopped;
  for(let i=0;;i++){
    stopped=(await readVikaStop(target,different)).state;
    if(stopped==="stopped")break;
    assert.ok(i<30,stopped);await delay(40);
  }
  assert.equal((await readVikaStop(target,different,true)).state,"stopped");
  assert.equal((await readVikaRoundResult(target,different)).state,"stopped");
  assert.equal((await readVikaRoundResult(target,key)).state,"result");
  assert.equal(turns.find(turn=>turn.task.id===sibling.id).task.id,sibling.id);
  const combinedKey="3-"+randomUUID();
  assert.equal((await submitVikaWorkOrder(target,{key:combinedKey,title:"Batch with another request",text:"Independent context-C request"})).state,"accepted");
  const combinedEvent=await connector.waitForEvent(event=>event.id==="dep-task-"+combinedKey+"-a1");
  const originalLine=row(combinedEvent);
  const extraLine=row({...combinedEvent,id:"another-owner-request",content:{text:"Do not interrupt this distinct request"}});
  const combined=manager.create({rows:[originalLine,extraLine],title:"Batch",requester:"fixture",runtime:"pi"});
  assert.equal(manager.get(combined.id).status,"running");
  assert.equal(manager.unseen(combined.id).length,0);
  assert.ok(db.prepare("SELECT seen_at_ms FROM task_inputs WHERE task_id=? AND seq=?").get(combined.id,extraLine.seq).seen_at_ms);
  assert.equal((await readVikaStop(target,combinedKey,true)).state,"requested");
  for(let i=0;;i++){
    const state=(await readVikaStop(target,combinedKey)).state;
    if(state==="additional-inputs")break;
    assert.ok(i<30,state);await delay(40);
  }
  assert.equal(manager.get(combined.id).status,"running");
  console.log("Pinned native task stop: requested becomes stopped only after the actual guarded worker stop, repeat is idempotent, wrong round did not stop.");
  console.log("Actual Connector and pinned Vika TaskManager: same original task, session and work directory reopened exactly once, distinct native conversation unaffected.");
} finally {
  if(child && child.exitCode===null){const exit=once(child,"exit");child.kill();await exit;}
  await connector.stop().catch(()=>{});
  manager.shutdown();inbox.stop();
  health.closeAllConnections();if(health.listening)await new Promise(resolve=>health.close(resolve));
  db.close();rmSync(dir,{recursive:true,force:true});
}
