import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { openStore } from "../node-platform/src/store.js";
import { createPlatformServer } from "../node-platform/src/server.js";
import { sessionCookieName,tokenDigest } from "../node-platform/src/auth.js";

const {chromium}=createRequire(import.meta.url)("playwright");
test("each owner can pause or resume the current worker without a sidebar shift",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const users=["alpha","bravo"].map((username,i)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    assert.ok(store.registerMember(username,"employee",username+" worker",username+"-worker"));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:randomBytes(32).toString("base64url")};
  });
  const sessions=new Map(users.map(user=>[tokenDigest(user.session),user]));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"alpha-worker",port:31000,expectedBinding:randomUUID(),token:randomUUID()+randomUUID()};
  assert.equal(store.recordDispatchIntent(1,{memberId:1,requestId:randomUUID(),title:"Pending workplace",
    instruction:"Pending workplace"},approval).state,"recorded");
  const original=store.conversationsForSpace(1)[0].anchor;
  const server=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},[approval]);
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port;
  const browser=await chromium.launch({executablePath:process.env.DEP_CHROMIUM,args:["--no-sandbox"]});
  t.after(()=>browser.close());
  for(const width of [320,390,681,1280]){
    const [a,b]=await Promise.all(users.map(async user=>{
      const ctx=await browser.newContext({viewport:{width,height:900}});
      await ctx.addCookies([{name:sessionCookieName(port),value:user.session,url:base}]);
      return ctx;
    }));
    try {
      const owner=await a.newPage(),other=await b.newPage();
      assert.equal((await owner.goto(base+"/team")).status(),200);
      assert.equal((await other.goto(base+"/team")).status(),200);
      const before=await owner.locator(".sidebar").boundingBox();
      assert.match(await owner.locator("main").innerText(),/可派工/);
      assert.equal(await owner.getByRole("link",{name:"向alpha worker发起派工"}).count(),1);
      await owner.getByRole("button",{name:"暂停接收新工单"}).click();
      await owner.getByRole("button",{name:"恢复接收新工单"}).waitFor({state:"visible"});
      assert.match(await owner.locator("main").innerText(),/已暂停派工/);
      await owner.reload();
      assert.equal(await owner.getByRole("link",{name:"向alpha worker发起派工"}).count(),0);
      assert.equal((await owner.goto(base+"/conversations?employee=1")).status(),404);
      assert.match(await owner.locator("main").innerText(),/当前不可派工/);
      assert.equal((await owner.goto(base+"/conversations/detail?anchor="+original)).status(),200);
      assert.match(await owner.locator("main").innerText(),/恢复后可重试原派工/);
      assert.equal(await owner.getByRole("button",{name:"重试本次派工"}).count(),0);
      const retry=await owner.request.post(base+"/conversations/retry",{headers:{Origin:base},form:{anchor:original}});
      assert.equal(retry.status(),403);
      assert.match(await retry.text(),/Pending workplace/);

      assert.equal((await owner.goto(base+"/team")).status(),200);
      const denied=await other.request.post(base+"/team/availability",
        {headers:{Origin:base},form:{member:"1",generation:"1",action:"resume"}});
      assert.equal(denied.status(),404);
      await owner.reload();
      assert.match(await owner.locator("main").innerText(),/已暂停派工/);
      await owner.getByRole("button",{name:"恢复接收新工单"}).click();
      const dispatchLink=owner.getByRole("link",{name:"向alpha worker发起派工"});
      await dispatchLink.waitFor({state:"visible"});
      assert.equal(await dispatchLink.count(),1);
      assert.deepEqual(await owner.locator(".sidebar").boundingBox(),before);
      assert.ok(await owner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    } finally {await a.close();await b.close();}
  }
  assert.ok(store.setMemberDispatchPaused(users[0],1,1,true,Date.now()));
  assert.equal(store.rotateEmployeeBinding("alpha",1,1,"replacement-alpha").state,"unresolved");
  const attempt=store.reservedDispatchForAnchor(1,original);
  const proof={intentId:attempt.id,bindingGeneration:1,attemptKey:attempt.attemptKey,bridgeBinding:approval.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t6",round:1,reportId:1,
    summary:"Recorded old-generation report",draft:"Synthetic completed work"}),"recorded");
  assert.deepEqual(store.rotateEmployeeBinding("alpha",1,1,"replacement-alpha"),{state:"pending_verification",generation:2});
  for(const width of [320,390,681,1280]){
    const ctx=await browser.newContext({viewport:{width,height:900}});
    try{
      await ctx.addCookies([{name:sessionCookieName(port),value:users[0].session,url:base}]);
      const owner=await ctx.newPage();
      assert.equal((await owner.goto(base+"/team")).status(),200);
      assert.match(await owner.locator("main").innerText(),/待验证/);
      assert.match(await owner.locator("main").innerText(),/当前实例为第 2 代/);
      assert.equal(await owner.getByRole("link",{name:"向alpha worker发起派工"}).count(),0);
      assert.doesNotMatch(await owner.locator("main").innerText(),/replacement-alpha/);
      assert.equal((await owner.goto(base+"/tasks/detail?anchor="+original)).status(),200);
      assert.match(await owner.locator("main").innerText(),/Recorded old-generation report/);
    } finally{await ctx.close();}
  }

});
