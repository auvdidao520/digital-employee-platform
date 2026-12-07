import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { test } from "node:test";
import { createPlatformServer } from "../../node-platform/src/server.js";
import { openStore } from "../../node-platform/src/store.js";
import { tokenDigest, sessionCookieName } from "../../node-platform/src/auth.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const executablePath = process.env.DEP_CHROMIUM;

test("leader UI preserves the shell through decision, denial, dispatch and return at four widths", async t => {
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const token=()=>randomBytes(32).toString("base64url");
  const owners=["alpha","bravo"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,spaceId:index+1,accountId:index+1,session:token()};
  });
  for(const [username,role,label,key] of [
    ["alpha","leader","Leader A","lead-a"],["alpha","employee","Worker A","worker-a"],
    ["bravo","leader","Leader B","lead-b"],["bravo","employee","Worker B","worker-b"]
  ]) assert.ok(store.registerMember(username,role,label,key));
  const [a,b]=owners;
  const sessions=new Map(owners.map(owner=>[tokenDigest(owner.session),owner]));
  const sent=new Map();
  const worker=createServer(async (request,response)=>{
    assert.equal(request.url,"/work-orders");
    let raw="";
    for await(const chunk of request)raw+=chunk;
    const input=JSON.parse(raw);
    const tries=(sent.get(input.key)??0)+1;
    sent.set(input.key,tries);
    if(tries===1)return response.writeHead(503).end();
    response.writeHead(202,{"Content-Type":"application/json"}).end(JSON.stringify({
      key:input.key,binding:request.headers["x-dep-binding"],queued:true
    }));
  });
  await once(worker.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>worker.close(resolve)));
  const approvals=[[1,2,"worker-a"],[2,4,"worker-b"]].map(([spaceId,memberId,bindingKey])=>({
    spaceId,memberId,bindingKey,generation:1,token:token(),port:worker.address().port,expectedBinding:randomUUID()
  }));
  const grants=[[1,1,"lead-a"],[2,3,"lead-b"]].map(([spaceId,memberId,bindingKey])=>({
    spaceId,memberId,bindingKey,generation:1,token:token()
  }));
  const server=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},approvals,null,[],{
    leaderPlanAccess:grants
  });
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port;
  const browser = await chromium.launch({executablePath,args:["--no-sandbox"]});
  t.after(()=>browser.close());
  async function context(width,owner) {
    const ctx=await browser.newContext({viewport:{width,height:900}});
    await ctx.addCookies([{name:sessionCookieName(port),value:owner.session,url:base}]);
    return ctx;
  }
  for(const width of [320,390,681,1280]) {
    const ctx=await context(width,a), other=await context(width,b);
    try {
      const page=await ctx.newPage(), outsider=await other.newPage();
      const errors=[];
      page.on("pageerror",error=>errors.push(error));
      assert.equal((await page.goto(base+"/team")).status(),200);
      assert.match(await page.locator("main").innerText(),/已授权协作/);
      const before=await page.locator(".sidebar").boundingBox();
      await page.getByRole("link",{name:"查看团队进度"}).click();
      assert.equal(page.url(),base+"/team/leader");
      await page.getByRole("link",{name:"打开派工计划"}).click();
      const assertShell=async()=>{
        assert.deepEqual(await page.locator(".sidebar").boundingBox(),before,"sidebar differs at "+width);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth), "overflow at "+width);
      };
      await assertShell();
      await page.getByRole("textbox",{name:"要完成什么"}).fill("Synthetic leader plan "+width);
      await page.getByRole("spinbutton",{name:"最多分几步"}).fill("2");
      await page.getByRole("button",{name:"新建目标"}).click();
      const detail=page.url();
      const id=new URL(detail).searchParams.get("id");
      assert.ok(id);
      assert.match(await page.locator("main").innerText(),/等待领导提交方案/);
      assert.equal((await outsider.goto(detail)).status(),404);
      assert.doesNotMatch(await outsider.locator("main").innerText(),/Synthetic leader plan/);
      const proposal=[{id:"collect",employee:2,text:"Collect local fixture",dependsOn:[]},
        {id:"summarize",employee:2,text:"Summarize local fixture",dependsOn:["collect"]}];
      const submit=steps=>fetch(base+"/api/leader/plans",{
        method:"POST",headers:{Authorization:"Bearer "+grants[0].token,Origin:base,"Content-Type":"application/json"},
        body:JSON.stringify({id,steps})
      });
      assert.equal((await submit(proposal)).status,200);
      await page.reload();
      assert.match(await page.locator("main").innerText(),/Worker A/);
      assert.equal((await submit([{...proposal[0],text:"Revised local fixture"},proposal[1]])).status,200);
      await page.getByRole("button",{name:"批准这个版本"}).click();
      assert.match(await page.getByRole("alert").innerText(),/方案已更新/);
      await page.getByRole("button",{name:"批准这个版本"}).click();
      assert.match(await page.locator("main").innerText(),/等待前置报告/);
      assert.equal(await page.getByRole("button",{name:"派发这一步"}).count(),1);
      await page.getByRole("button",{name:"派发这一步"}).click();
      assert.match(await page.getByRole("alert").innerText(),/未确认接收/);
      await page.getByRole("button",{name:"重试原工单"}).click();
      assert.match(await page.locator("main").innerText(),/已接收，待报告/);
      assert.match(await page.locator("main").innerText(),/0 \/ 2 步有核验报告/);
      await page.getByRole("link",{name:"查看原工单"}).click();
      assert.match(page.url(),/\/tasks\/detail\?anchor=/);
      await page.getByRole("link",{name:"返回派工计划"}).click();
      assert.equal(page.url(),detail);
      await page.reload();
      await assertShell();
      assert.match(await page.locator("main").innerText(),/已接收，待报告/);
      assert.deepEqual(errors,[]);
    } finally { await ctx.close(); await other.close(); }
  }
  assert.deepEqual([...sent.values()],[2,2,2,2]);
});
