import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { openStore } from "../../node-platform/src/store.js";
import { createPlatformServer } from "../../node-platform/src/server.js";
import { createPrivateKnowledge } from "../../node-platform/src/private-knowledge.js";

const executable = process.argv[2];
assert.ok(executable, "Pass the tested openviking-server executable");
const path = mkdtempSync(join(tmpdir(),"dep-ov-private-"));
const fixtureKey = () => randomUUID()+randomUUID();
const rootKey = fixtureKey();
let failEmbedding = false;
const models = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    let result;
    if (request.url === "/v1/embeddings") {
      if (failEmbedding) {
        response.writeHead(400, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: { message: "synthetic embedding rejection" } }));
        return;
      }
      const values = Array.isArray(input.input) ? input.input : [input.input];
      result = { object:"list", model:input.model, data:values.map((item,index)=>{
        const bytes=createHash("sha256").update(JSON.stringify(item)).digest();
        return {object:"embedding",index,embedding:Array.from({length:16},(_,i)=>(bytes[i]+1)/256)};
      }), usage:{prompt_tokens:1,total_tokens:1} };
    } else if (request.url === "/v1/chat/completions") {
      result = { id:"fixture", object:"chat.completion", created:0, model:input.model,
        choices:[{index:0,message:{role:"assistant",content:"Synthetic test summary."},finish_reason:"stop"}],
        usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2} };
    } else { response.writeHead(404).end(); return; }
    response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(result));
  } catch { response.writeHead(400).end(); }
});
await once(models.listen(0,"127.0.0.1"),"listening");
const portProbe = createServer();
await once(portProbe.listen(0,"127.0.0.1"),"listening");
const port = portProbe.address().port;
await new Promise(resolve=>portProbe.close(resolve));
const url = "http://127.0.0.1:" + port;
const apiBase = "http://127.0.0.1:"+models.address().port+"/v1";
const configPath = join(path,"ov.conf");
writeFileSync(configPath,JSON.stringify({
  storage:{workspace:join(path,"storage"),vectordb:{name:"context",backend:"local"},agfs:{backend:"local"}},
  server:{ host:"127.0.0.1",port,auth_mode:"api_key",root_api_key:rootKey },
  embedding:{dense:{provider:"openai",api_base:apiBase,api_key:"fixture-not-a-model-key",dimension:16,model:"text-embedding-3-small"}},
  vlm:{provider:"openai",api_base:apiBase,api_key:"fixture-not-a-model-key",model:"fixture-chat"}
}),{mode:0o600});
const child=spawn(executable,["--config",configPath],{cwd:path,env:{...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_proxy$/i.test(name))),OPENVIKING_CONFIG_FILE:configPath,NO_PROXY:"127.0.0.1,localhost",no_proxy:"127.0.0.1,localhost"},stdio:["ignore","pipe","pipe"]});
let logs="";
for(const stream of [child.stdout,child.stderr])stream.on("data", b=>{logs=(logs+b).slice(-16000)});
const exit=once(child,"exit");
async function request(route, key, data) {
  const response=await fetch(url+route,{method:data===undefined?"GET":"POST",
    headers:{...(key?{"X-API-Key":key}:{}),...(data===undefined?{}:{"Content-Type":"application/json"})},
    body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(20000)});
  let result; try{ result=await response.json(); }catch{}
  return { status:response.status, body:result };
}
function success(result, name) {
  assert.ok(result.status>=200&&result.status<300&&result.body?.status==="ok",name+": "+result.status+" "+JSON.stringify(result.body?.error));
  return result.body.result;
}
const read=(key,uri)=>request("/api/v1/content/read?"+new URLSearchParams({uri}),key);
try{
  let ready=false;
  for(let attempt=0;attempt<120;attempt++){
    if(child.exitCode!==null)break;
    try{ready=(await request("/health")).status===200;}catch{}
    if(ready)break;
    await wait(250);
  }
  if(!ready)throw Error("OpenViking is not ready: "+logs.replaceAll(rootKey,"[test key]"));
  const adminAccount=success(await request("/api/v1/admin/accounts",rootKey,{account_id:"dep_fixture",admin_user_id:"fixture_admin"}),"account creation");
  async function user(user_id){
    const result=success(await request("/api/v1/admin/accounts/dep_fixture/users",rootKey,{user_id,role:"user"}),"user creation");
    assert.equal(typeof result.user_key,"string","normal user's own key returned");
    return result.user_key;
  }
  const a=await user("alice"), b=await user("bob");
  const folder="viking://~/resources/digital-employee", uri=folder+"/private.md";
  const explicit="viking://user/alice/resources/digital-employee/private.md";
  const aNote="A-only synthetic receipt "+randomUUID();
  const bNote="B-only synthetic receipt "+randomUUID();
  for(const [key,note] of [[a,aNote],[b,bNote]]){
    success(await request("/api/v1/fs/mkdir",key,{uri:folder}),"create private directory");
    success(await request("/api/v1/content/write",key,{uri,content:note,mode:"replace",wait:true}),"write own private file");
    assert.equal(success(await read(key,uri),"read own file").trim(),note);
  }
  assert.equal(success(await read(a,explicit),"owner can read explicit path").trim(),aNote);
  const bLookup=await read(b,explicit);
  assert.ok([403,404].includes(bLookup.status),"same-account user must not read Alice's explicit path: "+bLookup.status);
  assert.doesNotMatch(JSON.stringify(bLookup.body),new RegExp(aNote));
  for (const [key,owner] of [[a,"alice"],[b,"bob"]]) {
    const result=success(await request("/api/v1/search/find",key,{query:"synthetic receipt",target_uri:folder,limit:10,score_threshold:0}),"scoped search");
    const hits=result.resources ?? [];
    assert.ok(hits.some(hit=>hit.uri.includes("/"+owner+"/")), "owner search must have actual indexed candidates");
    const opposite=owner==="alice"?"bob":"alice";
    assert.ok(hits.every(hit=>!hit.uri.includes("/"+opposite+"/")),"no cross-user search results");
    console.log(owner+" search has "+hits.length+" same-owner hits");
  }
  const knowledge=createPrivateKnowledge({port,spaces:[
    {spaceId:1,account:"dep_fixture",user:"alice",apiKey:a,allowImport:true}, {spaceId:2,account:"dep_fixture",user:"bob",apiKey:b,allowImport:true}
  ]});
  for (const [space,body] of [[1,aNote],[2,bNote]]) {
    const listing=await knowledge.list(space);
    assert.equal(listing.state,"ready");
    assert.ok(listing.files.some(file=>file.name==="private.md"));
    const search=await knowledge.list(space,"synthetic receipt");
    assert.equal(search.state,"ready");
    assert.ok(search.files.some(file=>file.name==="private.md"));
    const own=await knowledge.read(space,"private.md");
    assert.equal(own.state,"ready");
    assert.equal(own.body.trim(),body);
  }
  assert.equal((await knowledge.list(3)).state,"disabled");
  assert.equal((await knowledge.read(2,explicit)).state,"missing");
  const wrong=createPrivateKnowledge({port,spaces:[{spaceId:8,account:"dep_fixture",user:"alice",apiKey:b}]});
  assert.equal((await wrong.read(8,"private.md")).state,"unavailable");
  assert.equal(typeof adminAccount.user_key,"string","expected ordinary-vs-admin fixture");
  const admin=createPrivateKnowledge({port,spaces:[{spaceId:9,account:"dep_fixture",user:"fixture_admin",apiKey:adminAccount.user_key}]});
  assert.equal((await admin.list(9)).state,"unavailable");
  console.log("Node adapter smoke: authorized lists, indexed searches, escaped path boundary, explicit wrong-key denial and no quota reviewer binding.");
  const platformStore=openStore(":memory:");
  let platform, processMcp, mcpExit;
  try {
    for (const username of ["alice","bob"]) {
      assert.ok(platformStore.createAccount(username,username,{salt:Buffer.alloc(16),hash:Buffer.alloc(64)}));
      assert.ok(platformStore.registerMember(username,"employee","Employee "+username,"worker-"+username));
    }
    const access=[{spaceId:1,memberId:1,generation:1,bindingKey:"worker-alice",role:"employee",token:fixtureKey()},
      {spaceId:2,memberId:2,generation:1,bindingKey:"worker-bob",role:"employee",token:fixtureKey()}];
    const config={port,spaces:[
      {spaceId:1,account:"dep_fixture",user:"alice",apiKey:a},
      {spaceId:2,account:"dep_fixture",user:"bob",apiKey:b}
    ]};
    platform=createPlatformServer(platformStore,[],config,[],{memberKnowledgeAccess:access});
    await once(platform.listen(0,"127.0.0.1"),"listening");
    const platformPort=platform.address().port;
    const mcpPath=fileURLToPath(new URL("./member-knowledge-mcp.mjs",import.meta.url));
    processMcp=spawn(process.execPath,[mcpPath],{env:{
      DEP_MEMBER_KNOWLEDGE_TOOL_PORT:String(platformPort),DEP_MEMBER_KNOWLEDGE_TOOL_TOKEN:access[0].token
    },stdio:["pipe","pipe","inherit"]});
    mcpExit=once(processMcp,"exit");
    const answers=createInterface({input:processMcp.stdout})[Symbol.asyncIterator]();
    let messageId=0;
    async function tool(name,args) {
      const id=++messageId;
      processMcp.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:args}})+"\n");
      const {value}=await answers.next();
      assert.ok(value);
      const answer=JSON.parse(value);
      assert.equal(answer.id,id);
      return answer.result;
    }
    const owner={spaceId:1,accountId:1};
    const query=()=>tool("search_private_knowledge",{q:"synthetic receipt"});
    const retrieve=()=>tool("read_private_knowledge",{file:"private.md"});
    assert.equal((await query()).isError,true);
    assert.equal(platformStore.setMemberKnowledgeGrant({spaceId:1,accountId:2},access[0],knowledge.bindingForSpace(1).scope,true,Date.now()),false);
    assert.ok(platformStore.setMemberKnowledgeGrant(owner,access[0],knowledge.bindingForSpace(1).scope,true,Date.now()));
    const hits=JSON.parse((await query()).content[0].text).referenceMaterial.files;
    assert.ok(hits.some(row=>row.name==="private.md"));
    const data=JSON.parse((await retrieve()).content[0].text).referenceMaterial.body;
    assert.equal(data.trim(),aNote);
    assert.doesNotMatch(data,new RegExp(bNote));
    assert.equal((await tool("read_private_knowledge",{file:"viking://user/bob/resources/digital-employee/private.md"})).isError,true);
    const bUnapproved=await fetch("http://127.0.0.1:"+platformPort+"/api/member/knowledge/detail?file=private.md",
      {headers:{Authorization:"Bearer "+access[1].token}});
    assert.equal(bUnapproved.status,403);
    const ticket=randomUUID(), scoped=knowledge.bindingForSpace(1);
    const unpublished=platformStore.beginKnowledgeImport(1,ticket,{
      name:"Real publish check",body:"Synthetic publication gate",extension:"md"
    },Date.now(),scoped);
    assert.equal(unpublished.state,"processing");
    const actual=await knowledge.write(1,unpublished.file,unpublished.body,scoped.target);
    assert.equal(actual.state,"indexed");
    assert.equal((await knowledge.read(1,unpublished.file)).body,unpublished.body);
    const readStaged=()=>tool("read_private_knowledge",{file:unpublished.file});
    assert.equal((await readStaged()).isError,true,"raw file is not readable until the platform confirms it");
    assert.ok(platformStore.finishKnowledgeImport(1,ticket,unpublished.lease,"indexed"));
    assert.equal(JSON.parse((await readStaged()).content[0].text).referenceMaterial.body,unpublished.body);
    assert.ok(platformStore.setMemberKnowledgeGrant(owner,access[0],knowledge.bindingForSpace(1).scope,false,Date.now()));
    assert.equal((await retrieve()).isError,true);
    console.log("Member reads: actual OpenViking MCP search and exact bytes, separate owner boundary and explicit revocation.");
  } finally {
    if(processMcp){processMcp.stdin.end();await mcpExit;}
    if(platform){platform.closeAllConnections();await new Promise(resolve=>platform.close(resolve));}
    platformStore.close();
  }
  const managed="import-"+randomUUID()+".txt";
  const bodyA="new synthetic import A "+randomUUID();
  const bodyB="new synthetic import B "+randomUUID();
  const targetA=knowledge.bindingForSpace(1).target, targetB=knowledge.bindingForSpace(2).target;
  assert.equal((await knowledge.write(2,managed,bodyB,targetA)).state,"denied");
  failEmbedding=true;
  assert.equal((await knowledge.write(1,managed,bodyA,targetA)).state,"unavailable");
  failEmbedding=false;
  assert.equal((await knowledge.write(1,managed,bodyA,targetA)).state,"indexed");
  assert.equal((await knowledge.write(2,managed,bodyB,targetB)).state,"indexed");
  assert.equal((await knowledge.read(1,managed)).body,bodyA);
  assert.equal((await knowledge.read(2,managed)).body,bodyB);
  console.log("OpenViking import: denied wrong target; embedding failure not reported as success; retry and same-name private reads verify the exact bytes.");
  const rotatedKey=success(await request("/api/v1/admin/accounts/dep_fixture/users/alice/key",rootKey,{}),
    "rotate Alice fixture key").user_key;
  assert.notEqual(rotatedKey,a);
  const rotated=createPrivateKnowledge({port,spaces:[
    {spaceId:1,account:"dep_fixture",user:"alice",apiKey:rotatedKey,allowImport:true}
  ]});
  assert.equal(rotated.bindingForSpace(1).scope,knowledge.bindingForSpace(1).scope);
  assert.notEqual(rotated.bindingForSpace(1).target,targetA);
  assert.equal((await rotated.read(1,managed)).body,bodyA);
  assert.equal((await rotated.write(1,managed,bodyA,targetA)).state,"denied");
  console.log("OpenViking key rotation: new key reads the same indexed file, but cannot replay an old ticket binding.");
  const anonymous=await read(undefined,explicit);
  assert.ok([401,403].includes(anonymous.status),"server is not in unauthenticated mode");
  console.log("OpenViking private-resource smoke: distinct same-account user keys, same relative URI private content, direct unauthorized explicit read rejected.");
} finally{
  if(child.exitCode===null)child.kill();
  await exit;
  await new Promise(resolve=>models.close(resolve));
  rmSync(path,{recursive:true,force:true});
}
