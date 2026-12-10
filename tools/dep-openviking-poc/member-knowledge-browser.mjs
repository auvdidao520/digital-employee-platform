import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { test } from "node:test";
import { openStore } from "../../node-platform/src/store.js";
import { createPlatformServer } from "../../node-platform/src/server.js";
import { tokenDigest,sessionCookieName } from "../../node-platform/src/auth.js";

const {chromium}=createRequire(import.meta.url)("playwright");
test("knowledge permission page only affects the selected owner's instance and preserves the shared shell",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const key=()=>randomBytes(32).toString("base64url");
  const users=["alpha","bravo","unconfigured"].map((username,i)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:i+1,spaceId:i+1,session:key(),apiKey:key()};
  });
  const pair=users.slice(0,2);
  for(const user of pair) {
    assert.ok(store.registerMember(user.username,"employee",user.username+" employee",user.username+"-worker"));
    user.grant={spaceId:user.spaceId,memberId:user.spaceId,bindingKey:user.username+"-worker",role:"employee",generation:1,token:key()};
  }
  const sources=createServer((req,res)=>{
    const subject=pair.find(row=>row.apiKey===req.headers["x-api-key"]);
    assert.ok(subject);
    const source="viking://user/"+subject.username+"/resources/digital-employee/fixture.md";
    const metadata={status:"ok",healthy:true,auth_mode:"api_key",role:"user",account_id:"shared",user_id:subject.username};
    const response=req.url==="/health"?metadata:{status:"ok",result:[{uri:source}]};
    res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(response));
  });
  await once(sources.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>sources.close(resolve)));
  const config={port:sources.address().port,spaces:pair.map(({spaceId,username,apiKey})=>({spaceId,user:username,account:"shared",apiKey}))};
  const sessions=new Map(users.map(user=>[tokenDigest(user.session),user]));
  const server=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},[],config,[],{memberKnowledgeAccess:pair.map(user=>user.grant)});
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port,path="/knowledge/member-access";
  const browser=await chromium.launch({executablePath:process.env.DEP_CHROMIUM,args:["--no-sandbox"]});
  t.after(()=>browser.close());
  for(const width of [320,390,681,1280]){
    const contexts=await Promise.all(users.map(async user=>{
      const context=await browser.newContext({viewport:{width,height:900}});
      await context.addCookies([{name:sessionCookieName(port),value:user.session,url:base}]);
      return context;
    }));
    try {
      const [page,other,unconfigured]=await Promise.all(contexts.map(ctx=>ctx.newPage()));
      const errors=[];
      page.on("pageerror",e=>errors.push(e));
      assert.equal((await page.goto(base+"/knowledge")).status(),200);
      const sidebar=await page.locator(".sidebar").boundingBox();
      await page.getByRole("link",{name:"管理成员读取权限"}).click();
      assert.match(await page.locator("main").innerText(),/alpha employee/);
      assert.doesNotMatch(await page.locator("main").innerText(),/bravo employee/);
      assert.match(await page.locator("main").innerText(),/未授权/);
      assert.equal((await unconfigured.goto(base+path)).status(),404);
      assert.equal((await other.goto(base+path)).status(),200);
      assert.doesNotMatch(await other.locator("main").innerText(),/alpha employee/);
      await page.getByRole("button",{name:"允许读取整个个人知识库"}).click();
      assert.match(await page.locator("main").innerText(),/已授权读取/);
      await page.reload();
      assert.match(await page.locator("main").innerText(),/已授权读取/);
      assert.equal((await fetch(base+"/api/member/knowledge",{headers:{Authorization:"Bearer "+users[0].grant.token}})).status,200);
      assert.equal((await fetch(base+"/api/member/knowledge",{headers:{Authorization:"Bearer "+users[1].grant.token}})).status,403);
      await page.getByRole("button",{name:"撤销读取权限"}).click();
      assert.match(await page.locator("main").innerText(),/未授权/);
      assert.equal((await fetch(base+"/api/member/knowledge",{headers:{Authorization:"Bearer "+users[0].grant.token}})).status,403);
      await page.getByRole("link",{name:"返回知识库"}).click();
      assert.equal(page.url(),base+"/knowledge");
      assert.deepEqual(await page.locator(".sidebar").boundingBox(),sidebar);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(errors,[]);
    } finally {await Promise.all(contexts.map(ctx=>ctx.close()));}
  }
});
