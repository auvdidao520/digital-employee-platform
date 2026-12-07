import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { once } from "node:events";
import { createRequire } from "node:module";
import { tokenDigest,sessionCookieName } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore,readMemberBinding } from "../src/store.js";
import { conversationDispatch } from "../src/conversation-dispatch.js";

test("historical bridge identity cannot be reused across employee generations and tenant manifests",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"dep-marker-history-")),file=join(dir,"isolated.sqlite");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const fresh=openStore(file);
  const expectedBinding=randomUUID();
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"a-original",port:33110,
    expectedBinding,token:randomBytes(32).toString("base64url")};
  function input(memberId) {return {memberId,requestId:randomUUID(),title:"Synthetic task",instruction:"Synthetic task"};}
  try{
    for(const user of ["alpha","beta"]){
      assert.ok(fresh.createAccount(user,user,{salt:randomBytes(16),hash:randomBytes(64)}));
    }
    assert.ok(fresh.registerMember("alpha","employee","A","a-original"));
    assert.ok(fresh.registerMember("beta","employee","B","b-worker"));
    const {intent}=fresh.recordDispatchIntent(1,input(1),approval);
    const proof={intentId:intent.id,attemptKey:intent.attemptKey,bindingGeneration:1,bridgeBinding:expectedBinding};
    assert.equal(fresh.recordDispatchAcceptance(1,proof),"recorded");
    assert.equal(fresh.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:1,reportId:1,
      summary:"Existing synthetic evidence",draft:"Existing result"}),"recorded");
    assert.ok(fresh.setMemberDispatchPaused({spaceId:1,accountId:1},1,1,true,Date.now()));
    assert.deepEqual(fresh.rotateEmployeeBinding("alpha",1,1,"a-new"),{state:"pending_verification",generation:2});
  }finally{fresh.close();}
  assert.equal(readMemberBinding(file,"beta","b-worker",expectedBinding),false);
  assert.equal(readMemberBinding(file,"alpha","a-new",expectedBinding),false);
  assert.equal(readMemberBinding(file,"alpha","a-new",randomUUID()),true);
  const store=openStore(file);
  t.after(()=>store.close());
  const reflected={...approval,spaceId:2,memberId:2,bindingKey:"b-worker",expectedBinding:expectedBinding.toUpperCase()};
  const sameEmployeeNewGeneration={...approval,generation:2,bindingKey:"a-new"};
  for (const candidate of [reflected,sameEmployeeNewGeneration]){
    const {spaceId,memberId}=candidate;
    const dispatch=conversationDispatch(store,[candidate]);
    assert.deepEqual(dispatch.employees(spaceId),[]);
    assert.equal(dispatch.scheduleTarget(spaceId,memberId),null);
    assert.equal((await dispatch.submit(spaceId,input(memberId))).state,"target-unavailable");
    assert.equal(store.recordDispatchIntent(spaceId,input(memberId),candidate).state,"target-unavailable");
  }
  const independent={...sameEmployeeNewGeneration,expectedBinding:randomUUID()};
  assert.equal(conversationDispatch(store,[independent]).employees(1).length,1);
  assert.equal(store.recordDispatchIntent(1,input(1),independent).state,"recorded");
  assert.deepEqual(store.conversationsForSpace(2),[]);
  assert.equal(store.dispatchResultForSpace(1,1).summary,"Existing synthetic evidence");
  if(process.env.DEP_CHROMIUM){
    const contextSecret=randomBytes(32).toString("base64url");
    const server=createPlatformServer({...store,principalForSession:digest=>digest===tokenDigest(contextSecret)?
      {spaceId:2,accountId:2,username:"beta",displayName:"Beta"}:null},[reflected]);
    await once(server.listen(0,"127.0.0.1"),"listening");
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const port=server.address().port,base="http://127.0.0.1:"+port;
    const {chromium}=createRequire(import.meta.url)("playwright");
    const browser=await chromium.launch({executablePath:process.env.DEP_CHROMIUM,args:["--no-sandbox"]});
    t.after(()=>browser.close());
    for(const width of [320,390,681,1280]){
      const ctx=await browser.newContext({viewport:{width,height:900}});
      try {
        await ctx.addCookies([{name:sessionCookieName(port),value:contextSecret,url:base}]);
        const page=await ctx.newPage();
        assert.equal((await page.goto(base+"/team")).status(),200);
        const before=await page.locator(".sidebar").boundingBox();
        assert.match(await page.locator("main").innerText(),/B.*待验证/s);
        assert.doesNotMatch(await page.locator("main").innerText(),/Existing synthetic evidence|可派工/);
        assert.equal((await page.goto(base+"/conversations?employee=2")).status(),404);
        assert.match(await page.locator("main").innerText(),/当前不可派工/);
        assert.deepEqual(await page.locator(".sidebar").boundingBox(),before);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      } finally {await ctx.close();}
    }
  }

});
