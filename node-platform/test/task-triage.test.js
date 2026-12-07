import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

test("triage keeps unknown and confirmed terminal states apart in the authenticated space", async t => {
  const dir = mkdtempSync(join(tmpdir(),"dep-triage-"));
  const store = openStore(join(dir,"work.sqlite"));
  t.after(() => { store.close(); rmSync(dir,{recursive:true,force:true}); });
  const owners = Array.from({length:2},(_,idx)=>{
    const i = idx+1, username = "triage.owner"+i;
    const principal = {accountId:i,spaceId:i,username,displayName:"Owner "+i};
    assert.ok(store.createAccount(username,principal.displayName,{salt:randomBytes(16),hash:randomBytes(64)}));
    assert.ok(store.registerMember(username,"employee","Worker "+i,"fixture-"+i));
    return {principal,token:randomBytes(32).toString("base64url"),approval:{spaceId:i,memberId:i,
      generation:1,bindingKey:"fixture-"+i,port:32000+i,expectedBinding:randomUUID(),token:randomUUID()+randomUUID()}};
  });
  const [owner, outsider] = owners;
  const sent = [];
  let allowReceipt = false;
  const bridge = createServer(async (request,response) => {
    assert.equal(request.url, "/work-orders");
    assert.equal(request.headers["x-dep-binding"],owner.approval.expectedBinding);
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    sent.push(body);
    return response.writeHead(allowReceipt ? 202 : 503, {"Content-Type":"application/json"}).end(
      JSON.stringify({queued:true,key:body.key,binding:owner.approval.expectedBinding}));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>bridge.close(resolve)));
  owner.approval.port = bridge.address().port;
  function seed(user,title,accepted) {
    const {approval:a} = user;
    const {intent} = store.recordDispatchIntent(a.spaceId,{
      memberId:a.memberId,requestId:randomUUID(),title,instruction:"synthetic workflow detail"
    },a);
    const proof={intentId:intent.id,bindingGeneration:intent.bindingGeneration,attemptKey:intent.attemptKey,bridgeBinding:a.expectedBinding};
    if (accepted) assert.equal(store.recordDispatchAcceptance(a.spaceId,proof),"recorded");
    return {proof, anchor:store.conversationsForSpace(a.spaceId).find(row => row.title===title).anchor};
  }
  const unknown = seed(owner,"My unconfirmed",false);
  seed(outsider,"Other unconfirmed",false);
  const ended = seed(owner,"My ended",true);
  assert.equal(store.recordDispatchTerminalObservation(1,unknown.proof,"handed-back",1),false);
  assert.equal(store.recordDispatchTerminalObservation(2,ended.proof,"handed-back",1),false);
  assert.equal(store.recordDispatchTerminalObservation(1,ended.proof,"binding-mismatch",1),false);
  assert.equal(store.recordDispatchTerminalObservation(1,ended.proof,"ended-without-result",1),true);
  assert.equal(store.dispatchTriageForSpace(1,"target-unavailable",[]).entries[0].anchor,unknown.anchor);
  const server = createPlatformServer({
    ...store, principalForSession: digest => owners.find(row=>tokenDigest(row.token)===digest)?.principal
  }, owners.map(row=>row.approval));
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port, base="http://127.0.0.1:"+port;
  const get=(path,user=owner) => fetch(base+path,{headers:{Cookie:sessionCookieName(port)+"="+user.token},redirect:"manual"});
  const board="/tasks/triage";
  const pending = await (await get(board+"?filter=unconfirmed")).text();
  assert.match(pending,/My unconfirmed.*接收未确认/s);
  assert.doesNotMatch(pending,/My ended|Other unconfirmed/);
  const endedPage = await (await get(board+"?filter=ended")).text();
  assert.match(endedPage,/My ended.*原实例已结束，未给出成功报告/s);
  assert.doesNotMatch(endedPage,/My unconfirmed|Other unconfirmed/);
  const pendingDetail = "/conversations/detail?"+new URLSearchParams({anchor:unknown.anchor,triage:"unconfirmed"});
  assert.match(await (await get(pendingDetail)).text(),/href="\/tasks\/triage\?filter=unconfirmed">返回派工异常/);
  assert.equal((await get(pendingDetail,outsider)).status,404);
  const retry=(user=owner)=>fetch(base+"/conversations/retry",{
    method:"POST",headers:{Origin:base,Cookie:sessionCookieName(port)+"="+user.token},
    body:new URLSearchParams({anchor:unknown.anchor,triage:"unconfirmed"}),redirect:"manual"
  });
  assert.equal((await retry(outsider)).status,404);
  assert.deepEqual(sent,[]);
  const failed = await retry();
  assert.equal(failed.status,502);
  assert.match(await failed.text(),/返回派工异常/);
  allowReceipt = true;
  const success = await retry();
  assert.equal(success.status,303);
  assert.equal(success.headers.get("Location"),"/tasks/detail?anchor="+unknown.anchor+"&triage=unconfirmed");
  assert.deepEqual(sent.map(input=>input.key), [unknown.proof.attemptKey, unknown.proof.attemptKey]);
  assert.doesNotMatch(await (await get(board+"?filter=unconfirmed")).text(),/My unconfirmed/);
  assert.equal((await get(board+"?filter=all&filter=ended")).status,400);
  assert.equal(store.recordDispatchResult(1,ended.proof,{state:"result",taskId:"t2",round:1,reportId:1,
    summary:"recovered",draft:"synthetic"}),"recorded");
  assert.doesNotMatch(await (await get(board+"?filter=ended")).text(),/My ended/);
});
