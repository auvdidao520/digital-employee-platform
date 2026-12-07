import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

test("leader summary and UI reflect only the authenticated team's mixed evidence", async t => {
  const dir=mkdtempSync(join(tmpdir(),"dep-lead-summary-"));
  const store=openStore(join(dir,"platform.sqlite"));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const [a,b,c]=["alpha","bravo","unbound"].map((username,idx)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {session:randomBytes(32).toString("base64url"),
      principal:{spaceId:idx+1,accountId:idx+1,username,displayName:username}};
  });
  for (const [owner,role,name,key] of [
    [a,"leader","Leader A","leader-a"],[b,"leader","Leader B","leader-b"],
    [a,"employee","Worker success","one-employee"],[a,"employee","Worker ended","two-employee"],
    [b,"employee","Foreign worker","other-employee"]
  ]) assert.ok(store.registerMember(owner.principal.username,role,name,key));
  function fixture(owner, memberId, bindingKey, mode) {
    const spaceId=owner.principal.spaceId;
    const approval={spaceId,memberId,generation:1,bindingKey,port:33000+memberId,
      expectedBinding:randomUUID(),token:randomUUID()+randomUUID()};
    const {intent}=store.recordDispatchIntent(spaceId,{memberId,requestId:randomUUID(),
      title:"Do not display from summaries",instruction:"raw task body"},approval);
    const proof={intentId:intent.id,bindingGeneration:1,attemptKey:intent.attemptKey,bridgeBinding:approval.expectedBinding};
    assert.equal(store.recordDispatchAcceptance(spaceId,proof),"recorded");
    if(mode==="ended")assert.ok(store.recordDispatchTerminalObservation(spaceId,proof,"ended-without-result",1));
    else assert.equal(store.recordDispatchResult(spaceId,proof,{state:"result",taskId:"t2",round:1,reportId:1,
      summary:"raw report summary",draft:"raw report body"}),"recorded");
    return approval;
  }
  const pa=fixture(a,3,"one-employee","reported");
  const approvals=[pa,fixture(a,4,"two-employee","ended"),fixture(b,5,"other-employee","reported")];
  const [la,lb]=["leader-a","leader-b"].map((bindingKey,i)=>({
    spaceId:i+1,memberId:i+1,bindingKey,generation:1,token:randomBytes(32).toString("base64url")
  }));
  const tokens=new Map([a,b,c].map(user=>[tokenDigest(user.session),user.principal]));
  let validLeader=true;
  const server=createPlatformServer({
    ...store, principalForSession:digest=>tokens.get(digest),
    leaderBindingForSpace: id=>validLeader?store.leaderBindingForSpace(id):null
  }, approvals,null,[la,lb]);
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port,base="http://127.0.0.1:"+port,api="/api/leader/summary";
  const request=(path,token,user)=>fetch(base+path,{redirect:"manual",headers:{
    ...(token?{Authorization:"Bearer "+token}:{}),
    ...(user?{Cookie:sessionCookieName(port)+"="+user.session}:{})
  }});
  assert.equal((await request(api)).status,401);
  assert.equal((await request(api,pa.token)).status,401);
  assert.equal((await request(api+"?spaceId=2",la.token)).status,400);
  const one=await (await request(api,la.token)).json();
  assert.equal(one.summary.partial,true);
  assert.equal(one.summary.tasksPath,"/tasks");
  assert.equal(one.summary.counts.reports,1);
  assert.equal(one.summary.counts.endedWithoutReport,1);
  assert.doesNotMatch(JSON.stringify(one),/Foreign|raw |Do not display|one-employee|33003/);
  const other=await (await request(api,lb.token)).json();
  assert.equal(other.summary.partial,false);
  assert.equal(other.summary.counts.reports,1);
  assert.doesNotMatch(JSON.stringify(other),/Leader A|Worker success/);
  assert.match(await (await request("/team",null,a)).text(),/已授权汇总/);
  const page=await (await request("/team/leader",null,a)).text();
  assert.match(page,/Worker success.*Worker ended/s);
  assert.match(page,/部分任务已有报告/);
  assert.match(page,/href="\/tasks">查看任务看板/);
  assert.doesNotMatch(page,/raw |Do not display|Foreign/);
  assert.equal((await request("/team/leader",null,c)).status,404);
  validLeader=false;
  assert.equal((await request(api,la.token)).status,403);
  const unbound=await (await request("/team",null,a)).text();
  assert.doesNotMatch(unbound,/已授权汇总/);
  assert.match(unbound,/领导工具未获授权/);
});
