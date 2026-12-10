import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { test } from "node:test";
import { artifactDigest,artifactId } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { openStore } from "../src/store.js";
import { taskArtifactsPage } from "../src/views.js";
import { createPlatformServer } from "../src/server.js";
import { sessionCookieName,tokenDigest } from "../src/auth.js";

function makeArtifact(name,text) {
  const content=Buffer.from(text),digest=artifactDigest(content);
  return {id:artifactId(name,digest),name,digest,content};
}

test("protects all-or-nothing artifact copies and serves those same bytes after old instance rotation",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const owners=["alpha","beta"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:index+1,spaceId:index+1,session:randomBytes(32).toString("base64url")};
  });
  const [a,b]=owners;
  assert.ok(store.registerMember(a.username,"employee","Fixture","artifact-original"));
  const binding=randomUUID(),token=randomBytes(32).toString("base64url");
  const first=makeArtifact("first.txt","private original 1");
  const second=makeArtifact("second.txt","private original 2");
  const files=[first,second];
  const receipt={taskId:"t1",round:1,reportId:1};
  let original,failSecond=true,calls=0;
  const bridge=createServer((request,response)=>{
    if(request.headers["x-dep-binding"]!==binding||request.headers.authorization!=="Bearer "+token){
      return response.writeHead(401).end();
    }
    calls++;
    const [,route,key,id]=request.url.split("/");
    if(route!=="work-order-artifacts"||key!==original?.attemptKey)return response.writeHead(404).end();
    const chosen=files.find(file=>file.id===id);
    if(id && (!chosen || (id===second.id && failSecond))) return response.writeHead(404).end();
    return response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({
      key,binding,report:receipt,files:(id?[chosen]:files).map(({id,name,digest,content})=>({
        id,name,digest,size:content.length,...(id===chosen?.id&&chosen?{contents:content.toString("base64")}:{})
      }))
    }));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>bridge.close(resolve)));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"artifact-original",port:bridge.address().port,token,expectedBinding:binding};
  original=store.recordDispatchIntent(1,{memberId:1,requestId:randomUUID(),title:"Synthetic proof",instruction:"Synthetic proof"},approval).intent;
  const proof={intentId:original.id,bindingGeneration:1,attemptKey:original.attemptKey,bridgeBinding:binding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  const report={state:"result",...receipt,summary:"Copies from verified report",draft:files.map(({name,digest})=>`[[dep-output:${name} sha256=${digest}]]`).join("\n")};
  assert.equal(store.recordDispatchResult(1,proof,report),"recorded");
  const [{anchor}]=store.conversationsForSpace(1);
  const sessions=new Map(owners.map(user=>[tokenDigest(user.session),user]));
  const app=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},[approval],null,[],{artifactArchiveEnabled:true});
  await once(app.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const port=app.address().port,base="http://127.0.0.1:"+port;
  const link="/tasks/artifacts?"+new URLSearchParams({anchor,triage:"ended"});
  function request(path,user=a,form) {
    return fetch(base+path,{redirect:"manual",method:form?"POST":"GET",
      headers:{Cookie:sessionCookieName(port)+"="+user.session,...(form?{Origin:base}:{})},body:form?new URLSearchParams(form):undefined});
  }
  const archive=(user=a)=>request("/tasks/artifacts/archive",user,{anchor,triage:"ended"});
  const browser = process.env.DEP_CHROMIUM ? await createRequire(import.meta.url)("playwright").chromium.launch({
    executablePath:process.env.DEP_CHROMIUM,args:["--no-sandbox"]
  }) : null;
  if(browser)t.after(()=>browser.close());
  async function verifyBrowser(archived) {
    if(!browser)return;
    const detail="/tasks/detail?"+new URLSearchParams({anchor,triage:"ended"});
    for(const width of [320,390,681,1280]){
      const context=await browser.newContext({viewport:{width,height:900},acceptDownloads:true});
      try {
        await context.addCookies([{name:sessionCookieName(port),value:a.session,url:base}]);
        const page=await context.newPage();
        assert.equal((await page.goto(base+detail)).status(),200);
        const sidebar=await page.locator(".sidebar").boundingBox();
        await page.getByRole("link",{name:"查看交付文件"}).click();
        await page.waitForURL(base+link);
        assert.equal(page.url(),base+link);
        assert.deepEqual(await page.locator(".sidebar").boundingBox(),sidebar);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if(archived) {
          assert.match(await page.locator("main").innerText(),/已保存平台副本/);
          assert.equal(await page.getByRole("button",{name:"保存全部交付文件副本"}).count(),0);
          const waiting=page.waitForEvent("download");
          await page.getByRole("link",{name:"下载 first.txt"}).click();
          const actual=await waiting;
          assert.equal(actual.suggestedFilename(),"first.txt");
          await actual.delete();
        } else {
          await page.getByRole("button",{name:"保存全部交付文件副本"}).click();
          await page.getByRole("alert").filter({hasText:"本次未能确认"}).waitFor({state:"visible"});
          assert.match((await page.getByRole("alert").allTextContents()).join(" "),/本次未能确认/);
        }
        await page.getByRole("link",{name:"返回原工单"}).click();
        await page.waitForURL(base+detail);
        assert.equal(page.url(),base+detail);
      } finally {await context.close();}
    }
  }

  assert.match(await (await request(link)).text(),/保存全部交付文件副本/);
  assert.equal((await archive(b)).status,404);
  assert.equal((await archive()).status,503);
  await verifyBrowser(false);
  assert.equal(store.deliveryArchiveForSpace(1,original.id,null),null);
  assert.equal(store.saveDeliveryArchive(b,original.id,approval,files.map(file=>({...file,bytes:file.content}))),"missing");
  assert.equal(store.saveDeliveryArchive(a,original.id,approval,[{...first,bytes:Buffer.from("bad")},{...second,bytes:second.content}]),"invalid");
  assert.ok(store.setMemberDispatchPaused(a,1,1,true,Date.now()));
  assert.equal(store.rotateEmployeeBinding(a.username,1,1,"next-worker").state,"has-live-attachments");
  failSecond=false;
  const saved=await archive();
  assert.equal(saved.status,303);
  assert.equal(saved.headers.get("location"),link);
  assert.match(await (await request(link)).text(),/已保存平台副本/);
  assert.deepEqual(store.rotateEmployeeBinding(a.username,1,1,"next-worker"),{state:"pending_verification",generation:2});
  const before=calls;
  assert.equal((await archive()).status,303);
  assert.equal((await request(link+"&file="+first.id,b)).status,404);
  for(const file of files) {
    const downloaded=await request(link+"&file="+file.id);
    assert.equal(downloaded.status,200);
    assert.equal(artifactDigest(Buffer.from(await downloaded.arrayBuffer())),file.digest);
    assert.match(downloaded.headers.get("content-disposition"),/attachment/);
  }
  await verifyBrowser(true);
  assert.equal(calls,before,"copied bytes are served without reading the old, retired binding");
});


test("preserves the original links and gives one accurate quota message",()=>{
  const page=taskArtifactsPage({username:"alpha",displayName:"Alpha"},"dispatch-original",
    {state:"unavailable"},null,"/tasks/detail?anchor=dispatch-original",{message:"个人交付副本已到 25 MiB 上限"});
  assert.match(page,/个人交付副本已到 25 MiB 上限/);
  assert.doesNotMatch(page,/暂时无法核实原实例/);
  assert.match(page,/\/tasks\/artifacts\?anchor=dispatch-original/);
});
