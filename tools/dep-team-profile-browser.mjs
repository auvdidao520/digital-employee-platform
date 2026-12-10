import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { openStore } from "../node-platform/src/store.js";
import { createPlatformServer } from "../node-platform/src/server.js";
import { sessionCookieName,tokenDigest } from "../node-platform/src/auth.js";

const {chromium}=createRequire(import.meta.url)("playwright");
test("position templates and an explicit expansion request preserve shell and account boundary",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const owners=["alpha","bravo","reviewer"].map((username,i)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:randomBytes(32).toString("base64url")};
  });
  assert.equal(store.setTeamRoleProfile("alpha","engineering"),"saved");
  assert.equal(store.setTeamRoleProfile("bravo","marketing"),"saved");
  assert.ok(store.setExpansionReviewer("reviewer",true));
  const sessions=new Map(owners.map(user=>[tokenDigest(user.session),user]));
  const server=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)});
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port;
  const browser=await chromium.launch({executablePath:process.env.DEP_CHROMIUM,args:["--no-sandbox"]});
  t.after(()=>browser.close());
  for(const width of [320,390,681,1280]){
    const contexts=await Promise.all(owners.map(async user=>{
      const context=await browser.newContext({viewport:{width,height:900}});
      await context.addCookies([{name:sessionCookieName(port),value:user.session,url:base}]);
      return context;
    }));
    try {
      const [a,b,review]=await Promise.all(contexts.map(item=>item.newPage()));
      const errors=[];a.on("pageerror",error=>errors.push(error));
      assert.equal((await a.goto(base+"/team")).status(),200);
      const sidebar=await a.locator(".sidebar").boundingBox();
      assert.match(await a.locator("main").innerText(),/技术/);
      await a.getByRole("link",{name:"增员申请"}).click();
      const select=a.getByRole("combobox",{name:"岗位"});
      assert.equal(await select.inputValue(),"engineering");
      await a.getByText("技术团队的常见员工职责").click();
      assert.ok(await a.getByText("代码审查",{exact:true}).isVisible());
      assert.equal(await a.getByRole("textbox",{name:"员工名称"}).inputValue(),"");
      await a.getByRole("textbox",{name:"员工名称"}).fill("Synthetic employee "+width);
      await a.getByRole("textbox",{name:"具体用途"}).fill("Verify synthetic workflow");
      await a.getByRole("button",{name:"提交增员申请"}).click();
      assert.match(await a.locator("main").innerText(),/待审批/);
      await a.reload();
      assert.match(await a.locator("main").innerText(),new RegExp("Synthetic employee "+width));
      await a.getByRole("link",{name:"返回我的团队"}).click();
      assert.deepEqual(await a.locator(".sidebar").boundingBox(),sidebar);
      assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.equal((await b.goto(base+"/team/expansion")).status(),200);
      assert.equal(await b.getByRole("combobox",{name:"岗位"}).inputValue(),"marketing");
      assert.doesNotMatch(await b.locator("main").innerText(),/Synthetic employee/);
      assert.equal((await b.goto(base+"/team/review")).status(),403);
      assert.equal((await review.goto(base+"/team/review")).status(),200);
      const entry=review.getByRole("form",{name:"审批 Synthetic employee "+width});
      assert.ok(await entry.isVisible());
      await entry.getByRole("button",{name:"批准"}).click();
      await a.reload();
      assert.match(await a.locator("main").innerText(),/待绑定/);
      assert.doesNotMatch(await a.locator("main").innerText(),/可派工/);
      assert.deepEqual(errors,[]);
    } finally {await Promise.all(contexts.map(item=>item.close()));}
  }
});
