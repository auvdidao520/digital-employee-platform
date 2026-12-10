import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { artifactDigest,artifactId } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { sessionCookieName,tokenDigest } from "../src/auth.js";
import { dispatchAnchor } from "../src/dispatch-anchors.js";

test("declared artifacts with an unreadable list show unverified, not a successful empty list",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const owner={username:"alpha",displayName:"Alpha",accountId:1,spaceId:1,session:randomBytes(32).toString("base64url")};
  assert.ok(store.createAccount(owner.username,owner.username,{salt:randomBytes(16),hash:randomBytes(64)}));
  assert.ok(store.registerMember(owner.username,"employee","Fixture","artifact-list-original"));
  const binding=randomUUID(),token=randomBytes(32).toString("base64url");
  const content=Buffer.from("declared delivery\n"),digest=artifactDigest(content);
  const file={id:artifactId("result.txt",digest),name:"result.txt",digest,content};
  const receipt={taskId:"t1",round:1,reportId:1};
  let declared,fileAvailable=true;
  const bridge=createServer((request,response)=>{
    if(request.headers["x-dep-binding"]!==binding||request.headers.authorization!=="Bearer "+token){
      return response.writeHead(401).end();
    }
    const [,route,key,id]=request.url.split("/");
    // The list request is temporarily unreadable; the known file still serves.
    if(route!=="work-order-artifacts"||key!==declared?.attemptKey||!id||id!==file.id||!fileAvailable){
      return response.writeHead(404).end();
    }
    return response.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({
      key,binding,report:receipt,
      files:[{id:file.id,name:file.name,digest,size:content.length,contents:content.toString("base64")}]
    }));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>bridge.close(resolve)));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"artifact-list-original",
    port:bridge.address().port,token,expectedBinding:binding};
  const record=(title,report)=>{
    const {intent}=store.recordDispatchIntent(1,
      {memberId:1,requestId:randomUUID(),title,instruction:"Synthetic proof"},approval);
    const proof={intentId:intent.id,bindingGeneration:1,attemptKey:intent.attemptKey,bridgeBinding:binding};
    assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
    assert.equal(store.recordDispatchResult(1,proof,report),"recorded");
    return intent;
  };
  declared=record("Declared",{state:"result",...receipt,summary:"Done",
    draft:`[[dep-output:${file.name} sha256=${digest}]]`});
  const undeclared=record("Undeclared",{state:"result",taskId:"t2",round:1,reportId:2,
    summary:"Done",draft:"No files in this report."});
  const anchorOf=intent=>dispatchAnchor(intent.attemptKey.slice(intent.attemptKey.indexOf("-")+1));
  const sessions=new Map([[tokenDigest(owner.session),owner]]);
  const app=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},[approval],null,[],{});
  await once(app.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const port=app.address().port,base="http://127.0.0.1:"+port;
  const get=path=>fetch(base+path,{headers:{Cookie:sessionCookieName(port)+"="+owner.session},redirect:"manual"});
  const listing=intent=>"/tasks/artifacts?"+new URLSearchParams({anchor:anchorOf(intent),triage:"ended"});

  const unverified=await get(listing(declared));
  assert.equal(unverified.status,503);
  const unverifiedPage=await unverified.text();
  assert.match(unverifiedPage,/暂时无法核实原实例中的交付文件/);
  assert.match(unverifiedPage,/重新核实/);
  assert.doesNotMatch(unverifiedPage,/没有已核验的下载文件/);

  const downloaded=await get(listing(declared)+"&file="+file.id);
  assert.equal(downloaded.status,200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),content);

  fileAvailable=false;
  const missing=await get(listing(declared)+"&file="+file.id);
  assert.equal(missing.status,404);
  assert.match(await missing.text(),/交付文件不存在、已失效或不可访问/);

  const empty=await get(listing(undeclared));
  assert.equal(empty.status,200);
  const emptyPage=await empty.text();
  assert.match(emptyPage,/没有已核验的下载文件/);
  assert.doesNotMatch(emptyPage,/暂时无法核实/);
});
