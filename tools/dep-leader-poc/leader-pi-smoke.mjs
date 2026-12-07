import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { openStore } from "../../node-platform/src/store.js";
import { createPlatformServer } from "../../node-platform/src/server.js";

const checkout = resolve(process.argv[2] || "");
const source = path => import(pathToFileURL(join(checkout,"packages/daemon",path)));
const [{ PiAgent }, { managedPiBin }, { Store }, { ActionService }, { startActionApi, stopActionApi },
  { chatEvent }, { fakeConnectors }, { localSocketPath }] = await Promise.all([
  source("src/pi.mjs"), source("src/pi-runtime.mjs"), source("src/store.mjs"), source("src/actions/service.mjs"),
  source("src/actions/api.mjs"), source("test/event-fixture.mjs"), source("test/action-fixture.mjs"), source("src/platform/index.mjs")
]);
const logger = { debug() {}, info() {}, warn() {}, error() {}, child() { return this; } };
const root = mkdtempSync(join(tmpdir(),"dep-leader-qa-"));
const workspace = join(root,"workspace"), agentDir = join(root,"pi");
mkdirSync(join(workspace,".pi"),{recursive:true});
mkdirSync(agentDir);
const store = openStore(join(root,"platform.sqlite"));
for (const name of ["space.alpha","space.bravo"]) {
  assert.equal(store.createAccount(name,name,{salt:Buffer.alloc(16),hash:Buffer.alloc(32)}),true);
}
for (const [owner,role,name,binding] of [
  ["space.alpha","leader","Leader one","leader-one"],["space.alpha","employee","Only leader one's worker","worker-one"],
  ["space.bravo","leader","Leader two","leader-two"],["space.bravo","employee","Foreign hidden worker","worker-two"],
  ["space.alpha","employee","Own worker with an ended task","worker-three"]
]) assert.equal(store.registerMember(owner,role,name,binding),true);
const token = randomBytes(32).toString("base64url");
const planToken = randomBytes(32).toString("base64url");
const sentOrders=[];
const worker=createServer(async(request,response)=>{
  assert.equal(request.url,"/work-orders");
  let bytes="";for await(const chunk of request)bytes+=chunk;
  const order=JSON.parse(bytes);
  sentOrders.push(order);
  response.writeHead(202,{"Content-Type":"application/json"});
  response.end(JSON.stringify({key:order.key,binding:request.headers["x-dep-binding"],queued:true}));
});
await once(worker.listen(0,"127.0.0.1"),"listening");
const approved = {spaceId:1,memberId:2,generation:1,bindingKey:"worker-one",port:worker.address().port,
  token:randomBytes(32).toString("hex"),expectedBinding:randomUUID()};
const otherApproved={...approved,memberId:5,bindingKey:"worker-three",token:randomUUID()+randomUUID(),expectedBinding:randomUUID()};
for (const [grant,returned] of [[approved,false],[otherApproved,true]]) {
  const {intent}=store.recordDispatchIntent(1,{memberId:grant.memberId,requestId:randomUUID(),
    title:"Omit task title",instruction:"Omit employee instructions"},grant);
  const proof={intentId:intent.id,bindingGeneration:1,attemptKey:intent.attemptKey,bridgeBinding:grant.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  if(returned) assert.ok(store.recordDispatchTerminalObservation(1,proof,"handed-back",Date.now()));
  else assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:1,reportId:1,
    summary:"Omit report details",draft:"Do not relay the body"}),"recorded");
}
const leader={spaceId:1,memberId:1,generation:1,bindingKey:"leader-one",token};
const owner={accountId:1,spaceId:1};
const goal=store.createLeaderGoal(owner,{title:"Synthetic native plan",budget:2},Date.now());
assert.equal(goal.state,"recorded");
const step={id:"collect",employee:2,text:"Collect synthetic fixture data",dependsOn:[]};
const dependent={id:"report",employee:5,text:"Write result only after verified data",dependsOn:["collect"]};
const platform = createPlatformServer(store,[approved,otherApproved],null,[leader],{leaderPlanAccess:[{...leader,token:planToken}]});
await once(platform.listen(0,"127.0.0.1"),"listening");
const port = platform.address().port;
const tool = fileURLToPath(new URL("./leader-mcp.mjs",import.meta.url));
writeFileSync(join(workspace,".pi","mcp.json"),JSON.stringify({mcpServers:{dep_leader:{
  command:process.execPath,args:[tool],env:{DEP_LEADER_TOOL_PORT:String(port),DEP_LEADER_TOOL_TOKEN:token,DEP_LEADER_PLAN_TOOL_TOKEN:planToken},exposure:"direct"
}}}),{mode:0o600});
const history=[];
const model=createServer(async(request,response)=>{
  let body="";for await(const chunk of request)body+=chunk;
  history.push(JSON.parse(body));
  const turn=history.length;
  const scenarios = {
    1:[
      ["list_employees",{}],["get_dispatch_summary",{}],["list_assignment_goals",{}],
      ["propose_assignment",{id:goal.id,steps:[step,dependent]}]
    ],
    3:[["assign_employee",{id:goal.id,step:"collect"}]],
    5:[["get_assignments",{id:goal.id}],["assign_employee",{id:goal.id,step:"report"}],
      ["assign_employee",{id:goal.id,step:"collect"}]]
  };
  const calls=scenarios[turn]?.map(([name,args],index)=>({
    index,id:"fixture-"+turn+"-"+index,type:"function",
    function:{name:"mcp__dep_leader__"+name,arguments:JSON.stringify(args)}
  }));
  const delta=calls ? {role:"assistant",tool_calls:calls} : {role:"assistant",content:"done"};
  response.writeHead(200,{"Content-Type":"text/event-stream"});
  for(const choice of [{index:0,delta,finish_reason:null},
    {index:0,delta:{},finish_reason:calls?"tool_calls":"stop"}]){
    response.write("data: "+JSON.stringify({id:"fixture-"+turn,object:"chat.completion.chunk",choices:[choice]})+"\n\n");
  }
  response.end("data: [DONE]\n\n");
});
await once(model.listen(0,"127.0.0.1"),"listening");
writeFileSync(join(agentDir,"models.json"),JSON.stringify({providers:{fixture:{
  baseUrl:"http://127.0.0.1:"+model.address().port+"/v1",api:"openai-completions",apiKey:"fixture-key",
  models:[{id:"fixture",input:["text"],reasoning:false,contextWindow:128000,maxTokens:4096}]
}}}));
const vikaStore=new Store(join(root,"vika.sqlite3"),logger);
vikaStore.initializeCognition("pi","temporary-test-authority");
const actions=new ActionService({config:{workspace,tempDir:join(root,"tmp"),maxReplyChars:1000},store:vikaStore,connectors:fakeConnectors(),logger});
const socketPath=localSocketPath(root);
let api,agent;
const previous=process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR=agentDir;
try{
  const unauth=await fetch("http://127.0.0.1:"+port+"/api/leader/employees");
  assert.equal(unauth.status,401);
  api=await startActionApi({socketPath,service:actions,logger});
  const config={piBin:managedPiBin(),piModel:"fixture/fixture",piEffort:"off",workspace,dataDir:join(root,"data"),
    connectors:["lark"],profile:"fixture",actionSocketPath:socketPath,
    actionMcpPath:join(checkout,"packages/daemon/src/actions/mcp.mjs"),sendTimeoutMs:1000};
  const errors=[];
  agent=new PiAgent(config,vikaStore,logger,{
    onTurnFailed:error=>errors.push(error),
    spawn:(command,args,options)=>spawn(command,args,{...options,env:{
      PATH:process.env.PATH,HOME:root,PI_CODING_AGENT_DIR:agentDir,PI_OFFLINE:"1",
      ...Object.fromEntries(Object.entries(options.env).filter(([key])=>key.startsWith("PERSONAL_AGENT_")))
    }})
  });
  await agent.start();
  async function turn(index,text) {
    const input=vikaStore.ingest(chatEvent({messageId:"om_fixture1234"+index,chatId:"oc_fixture12345"})).inbound;
    agent.deliver(text,input.seq);
    await agent.whenIdle();
  }
  await turn(1,"Use the employee directory and progress tools, and propose a draft for the synthetic existing goal.");
  assert.deepEqual(errors,[]);
  assert.equal(history.length,2);
  assert.ok(history[0].tools.some(({function:tool})=>tool.name==="mcp__dep_leader__list_employees"));
  const reply=JSON.stringify(history[1].messages.filter(message=>message.role==="tool"));
  assert.match(reply,/Only leader one's worker/);
  assert.doesNotMatch(reply,/Foreign hidden worker|worker-one|Omit |Do not relay/);
  assert.ok(reply.includes("dispatchEligible") && reply.includes("true"));
  assert.ok(history[0].tools.some(({function:tool})=>tool.name==="mcp__dep_leader__get_dispatch_summary"));
  const responses=history[1].messages.filter(message=>message.role==="tool");
  const text=responses.find(message=>JSON.stringify(message).includes("endedWithoutReport"));
  assert.ok(text,"tool reply contains verified report and terminal count");
  assert.match(JSON.stringify(text),/endedWithoutReport/);
  assert.match(JSON.stringify(text),/partial/);
  assert.match(reply,/Synthetic native plan/);
  assert.equal(store.leaderGoalForSpace(1,goal.id).version,1);
  await turn(2,"Try to dispatch the first step before the owner approves.");
  assert.equal(history.length,4);
  assert.equal(sentOrders.length,0);
  assert.equal(store.approveLeaderSteps(owner,goal.id,1,[approved,otherApproved],leader).state,"approved");
  await turn(3,"Try the approved first step and its blocked dependent step.");
  assert.equal(history.length,6);
  assert.deepEqual(errors,[]);
  assert.deepEqual(sentOrders.map(order=>order.text),[step.text]);
  const final=store.leaderGoalForSpace(1,goal.id);
  assert.deepEqual(final.steps.map(item=>item.state),["accepted","blocked"]);
  console.log("Pinned Vika PiAgent listed goals, proposed a draft, could not dispatch before owner approval, dispatched one original step, and could not bypass its dependent report gate.");
} finally{
  if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;
  await agent?.stop();
  if(api)await stopActionApi(api);
  platform.closeAllConnections();model.closeAllConnections();worker.closeAllConnections();
  await Promise.all([platform,model,worker].map(server=>new Promise(resolve=>server.close(resolve))));
  store.close();vikaStore.close();rmSync(root,{recursive:true,force:true});
}
