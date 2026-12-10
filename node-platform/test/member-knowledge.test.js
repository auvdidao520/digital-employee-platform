import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPrivateKnowledge } from "../src/private-knowledge.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest,sessionCookieName } from "../src/auth.js";

test("members start denied; only owner can grant tenant-scoped knowledge and revoke an in-flight result",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const key=()=>randomBytes(32).toString("base64url");
  const [a,b]=["alpha","bravo"].map((username,i)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:key(),apiKey:key()};
  });
  assert.ok(store.registerMember(a.username,"employee","A employee","a-worker"));
  assert.ok(store.registerMember(b.username,"employee","B employee","b-worker"));
  assert.ok(store.registerMember(a.username,"leader","A leader","a-leader"));
  const members=[[1,1,"a-worker","employee"],[2,2,"b-worker","employee"],[1,3,"a-leader","leader"]]
    .map(([spaceId,memberId,bindingKey,role])=>({spaceId,memberId,bindingKey,role,generation:1,token:key()}));
  const backendRequests=[];
  let imported = null;
  let pauseRealRead=null;
  const service=createServer(async(req,res)=>{
    const owner=[a,b].find(owner=>owner.apiKey===req.headers["x-api-key"]);
    assert.ok(owner);
    const url=new URL(req.url,"http://localhost");
    backendRequests.push([owner.username,url.pathname]);
    const prefix="viking://user/"+owner.username+"/resources/digital-employee";
    let value;
    if(url.pathname==="/health"){
      value={status:"ok",healthy:true,auth_mode:"api_key",role:"user",account_id:"same",user_id:owner.username};
    } else if(url.pathname==="/api/v1/content/read") {
      const name=url.searchParams.get("uri").slice(prefix.length+1);
      assert.ok([imported,"sample.md"].includes(name));
      if(pauseRealRead)await pauseRealRead();
      value={status:"ok",result:name===imported?"Managed release body":"Private "+owner.username+" body"};
    } else if(url.pathname==="/api/v1/search/find") {
      let raw="";
      for await(const chunk of req)raw+=chunk;
      const payload=JSON.parse(raw);
      assert.equal(payload.target_uri,prefix);
      value={status:"ok",result:{resources:[{uri:prefix+"/sample.md",abstract:"Private "+owner.username+" search"},
        {uri:"viking://user/foreign/resources/digital-employee/hidden.md",abstract:"Not allowed"},
        ...(imported?[{uri:prefix+"/"+imported,abstract:"Staged content"}]:[])]}};
    } else if(url.pathname==="/api/v1/fs/ls"){
      value={status:"ok",result:[{uri:prefix+"/sample.md"}]};
    } else { throw Error("Unexpected backend path"); }
    res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(value));
  });
  await once(service.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>service.close(resolve)));
  const config={port:service.address().port,spaces:[a,b].map(({spaceId,username,apiKey})=>({spaceId,user:username,account:"same",apiKey}))};
  const grants=new Map([a,b].map(user=>[tokenDigest(user.session),user]));
  const server=createPlatformServer({...store,principalForSession:digest=>grants.get(digest)},[],config,[],{memberKnowledgeAccess:members});
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port,ui="/knowledge/member-access",api="/api/member/knowledge";
  function browser(path,user=a,body) {
    return fetch(base+path,{redirect:"manual",method:body?"POST":"GET",headers:{
      Cookie:sessionCookieName(port)+"="+user.session,...(body?{Origin:base}:{})
    },body:body?new URLSearchParams(body):undefined});
  }
  function tool(path,member=members[0]) {
    return fetch(base+path,{headers:{Authorization:"Bearer "+member.token}});
  }
  assert.match(await (await browser("/knowledge")).text(),/管理成员读取权限/);
  assert.doesNotMatch(await (await browser(ui)).text(),/B employee/);
  assert.equal((await tool(api)).status,403);
  assert.equal((await tool(api,{token:a.apiKey})).status,401);
  assert.equal((await browser(ui,b,{member:"1",action:"grant"})).status,404);
  assert.equal((await browser(ui,a,{member:"1",action:"grant"})).status,303);
  assert.equal((await tool(api+"?spaceId=2")).status,400);
  assert.equal((await tool(api+"/detail?file="+encodeURIComponent("viking://user/bravo/resources/digital-employee/sample.md"))).status,400);
  assert.deepEqual(await (await tool(api+"?q=sample")).json(),{state:"ready",files:[{name:"sample.md",summary:"Private alpha search"}]});
  assert.equal((await (await tool(api+"/detail?file=sample.md")).json()).body,"Private alpha body");
  assert.equal((await tool(api,members[2])).status,403);
  assert.equal((await tool(api,members[1])).status,403);
  assert.ok(backendRequests.every(([user])=>user==="alpha"));
  const ticket=randomUUID(),target=createPrivateKnowledge(config).bindingForSpace(1);
  const staged=store.beginKnowledgeImport(1,ticket,{name:"Ready proof",body:"Managed release body",extension:"md"},Date.now(),target);
  imported=staged.file;
  assert.equal((await tool(api+"/detail?file="+imported)).status,404);
  assert.doesNotMatch(await (await tool(api+"?q=sample")).text(),/Staged content/);
  assert.equal((await browser("/knowledge/detail?file="+imported)).status,404);
  assert.ok(store.finishKnowledgeImport(1,ticket,staged.lease,"indexed"));
  assert.match(await (await tool(api+"?q=sample")).text(),/Ready proof/);
  assert.equal((await (await tool(api+"/detail?file="+imported)).json()).body,"Managed release body");

  let readStarted,finishRead;
  const started=new Promise(resolve=>{readStarted=resolve;});
  const delayed=new Promise(resolve=>{finishRead=resolve;});
  pauseRealRead=async()=>{readStarted();await delayed;};
  const pending=tool(api+"/detail?file=sample.md");
  await started;
  assert.equal((await browser(ui,a,{member:"1",action:"revoke"})).status,303);
  assert.equal((await browser(ui,a,{member:"1",action:"grant"})).status,303);
  finishRead();
  const after=await pending;
  assert.equal(after.status,403);
  assert.doesNotMatch(await after.text(),/Private alpha body/);
  assert.equal((await tool(api)).status,200);
  assert.equal((await browser(ui,a,{member:"1",action:"revoke"})).status,303);
  assert.equal((await tool(api)).status,403);
});
