import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { sessionCookieName,tokenDigest } from "../src/auth.js";

test("team templates share policy but never accounts, employees or manual quota",async t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const users=["alpha","beta","marketing","reviewer"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    return {username,displayName:username,accountId:index+1,spaceId:index+1,session:randomBytes(32).toString("base64url")};
  });
  const [a,b,c,r]=users;
  assert.equal(store.teamRoleProfileForSpace(1),null);
  assert.equal(store.employeeQuotaForSpace(1).quota,null);
  assert.equal(store.setTeamRoleProfile("alpha","engineering"),"saved");
  assert.equal(store.setTeamRoleProfile("beta","engineering"),"saved");
  assert.equal(store.setTeamRoleProfile("marketing","marketing"),"saved");
  assert.equal(store.setTeamRoleProfile("missing","product"),"missing");
  assert.equal(store.setTeamRoleProfile("alpha","root"),"invalid-role");
  assert.deepEqual(store.membersForSpace(1),[]);
  assert.deepEqual(store.membersForSpace(2),[]);
  assert.deepEqual({...store.employeeQuotaForSpace(1)},{quota:4,used:0});
  assert.deepEqual({...store.employeeQuotaForSpace(3)},{quota:3,used:0});
  for(let index=1;index<=4;index++){
    assert.ok(store.registerMember("alpha","employee","Private alpha "+index,"alpha-"+index));
  }
  assert.ok(store.registerMember("alpha","leader","Alpha leader","alpha-leader"));
  assert.equal(store.registerMember("alpha","employee","Over quota","over-quota"),false);
  assert.equal(store.setTeamRoleProfile("alpha","product"),"too-many-employees");
  // An explicit override equal to the effective default is still explicit.
  assert.ok(store.setEmployeeQuota("alpha",4));
  assert.equal(store.setTeamRoleProfile("alpha","product"),"saved");
  assert.equal(store.teamRoleProfileForSpace(1).manualQuota,1);
  assert.deepEqual({...store.employeeQuotaForSpace(1)},{quota:4,used:4});
  assert.deepEqual({...store.employeeQuotaForSpace(2)},{quota:4,used:0});
  assert.equal(store.createExpansionRequest(1,{name:"Review candidate",role:"engineering",purpose:"Test boundary"}),"created");
  assert.ok(store.setExpansionReviewer("reviewer",true));
  const [{id}]=store.expansionReviewQueue(4);
  assert.equal(store.reviewExpansion(4,id,"approved"),"approved");
  assert.equal(store.reviewExpansion(4,id,"approved"),"unavailable");
  assert.deepEqual({...store.employeeQuotaForSpace(1)},{quota:5,used:5});
  assert.deepEqual(store.membersForSpace(2),[]);
  const sessions=new Map(users.map(user=>[tokenDigest(user.session),user]));
  const site=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)});
  await once(site.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>site.close(resolve)));
  const port=site.address().port,base="http://127.0.0.1:"+port;
  async function page(path,user) {
    const response=await fetch(base+path,{headers:{Cookie:sessionCookieName(port)+"="+user.session}});
    assert.equal(response.status,200);
    return response.text();
  }
  assert.match(await page("/team",a),/账号独立额度/);
  assert.doesNotMatch(await page("/team",b),/Private alpha|Review candidate/);
  assert.match(await page("/team/expansion",b),/代码审查/);
  assert.match(await page("/team/expansion",c),/内容草稿/);
  assert.doesNotMatch(await page("/team/expansion",c),/代码审查/);
  assert.doesNotMatch(await page("/team",r),/团队模板/);
});
