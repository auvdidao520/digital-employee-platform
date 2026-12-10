import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { conversationDispatch } from "../src/conversation-dispatch.js";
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
  let allowReceipt = false, reportMode = "timeout", failObservationWrite = true;
  const reads = [];
  const bridge = createServer(async (request,response) => {
    assert.equal(request.headers["x-dep-binding"],owner.approval.expectedBinding);
    if (request.method === "GET") {
      assert.match(request.url,/^\/work-order-results\//);
      const key = decodeURIComponent(request.url.split("/").at(-1));
      reads.push(key);
      if (reportMode === "timeout") return;
      const result = reportMode === "terminal" ? {state:"ended-without-result"} :
        reportMode === "stopped" ? {state:"stopped"} : {state:"result",taskId:"t2",round:1,reportId:1,summary:"recovered",draft:"synthetic"};
      return response.writeHead(200,{"Content-Type":"application/json"}).end(
        JSON.stringify({key,result,binding:owner.approval.expectedBinding}));
    }
    assert.equal(request.url, "/work-orders");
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
  t.mock.method(console,"error",()=>{});
  const server = createPlatformServer({
    ...store,
    recordDispatchTerminalObservation(...args) {
      if (failObservationWrite) throw new Error("fixture write failure");
      return store.recordDispatchTerminalObservation(...args);
    },
    principalForSession: digest => owners.find(row=>tokenDigest(row.token)===digest)?.principal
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
  const fetchReport=()=>fetch(base+"/tasks/refresh-report",{
    method:"POST",headers:{Origin:base,Cookie:sessionCookieName(port)+"="+owner.token},
    body:new URLSearchParams({anchor:unknown.anchor,triage:"ended"}),redirect:"manual"
  });
  async function refreshAndRead() {
    const result=await fetchReport();
    assert.equal(result.status,303);
    const detail=result.headers.get("Location");
    assert.equal(new URL(detail,base).searchParams.get("triage"),"ended");
    const page=await (await get(detail)).text();
    assert.match(page,/href="\/tasks\/triage\?filter=ended">返回派工异常/);
    return page;
  }
  assert.match(await refreshAndRead(),/未能核实最终报告/);
  const statePage=()=>get(board+"?filter=ended").then(response=>response.text());
  assert.doesNotMatch(await statePage(),/My unconfirmed/);
  reportMode="terminal";
  assert.match(await refreshAndRead(),/异常看板未更新/);
  assert.doesNotMatch(await statePage(),/My unconfirmed/);
  failObservationWrite=false;
  assert.match(await refreshAndRead(),/该轮任务/);
  assert.match(await statePage(),/My unconfirmed.*原实例已结束/s);
  reportMode="stopped";
  const stopped=await refreshAndRead();
  assert.match(stopped,/原实例已确认停止。此状态不是平台发出的撤回回执/);
  assert.match(await statePage(),/My unconfirmed.*原实例已确认停止/s);
  reportMode="final";
  assert.match(await refreshAndRead(),/recovered/);
  assert.doesNotMatch(await statePage(),/My unconfirmed/);
  assert.deepEqual(reads,Array(5).fill(unknown.proof.attemptKey));
});

test("verified empty final report lands on the ended triage board, unfinished states do not", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  assert.ok(store.createAccount("empty.report","Empty Report",{salt:randomBytes(16),hash:randomBytes(64)}));
  assert.ok(store.registerMember("empty.report","employee","Worker","empty-report-fixture"));
  const expectedBinding = randomUUID();
  let reportMode = "in-progress";
  const bridge = createServer(async (request,response) => {
    assert.equal(request.headers["x-dep-binding"],expectedBinding);
    if (request.method === "GET") {
      assert.match(request.url,/^\/work-order-results\//);
      const key = decodeURIComponent(request.url.split("/").at(-1));
      const result = reportMode === "no-result" ?
        {state:"no-result",taskId:"t1",round:1,reportId:7} : {state:reportMode};
      return response.writeHead(200,{"Content-Type":"application/json"}).end(
        JSON.stringify({key,result,binding:expectedBinding}));
    }
    assert.equal(request.url,"/work-orders");
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    return response.writeHead(202,{"Content-Type":"application/json"}).end(
      JSON.stringify({queued:true,key:body.key,binding:expectedBinding}));
  });
  await once(bridge.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>bridge.close(resolve)));
  const approvals = [{spaceId:1,memberId:1,generation:1,bindingKey:"empty-report-fixture",
    port:bridge.address().port,expectedBinding,token:randomUUID()+randomUUID()}];
  const dispatch = conversationDispatch(store,approvals);
  const record = await dispatch.submit(1,{memberId:1,requestId:randomUUID(),instruction:"synthetic empty report"});
  assert.equal(record.state,"accepted");
  const endedEntries = () => store.dispatchTriageForSpace(1,"ended",approvals).entries;
  for (const state of ["in-progress","awaiting-report"]) {
    reportMode = state;
    assert.equal(await dispatch.refreshReport(1,record.anchor),state);
    assert.deepEqual(endedEntries(),[]);
  }
  reportMode = "no-result";
  assert.equal(await dispatch.refreshReport(1,record.anchor),"no-result");
  const entries = endedEntries();
  assert.equal(entries.length,1);
  assert.equal(entries[0].anchor,record.anchor);
  assert.equal(entries[0].state,"ended");
  assert.equal(entries[0].label,"原实例已结束，未给出成功报告");
  const {id} = store.reservedDispatchForAnchor(1,record.anchor);
  assert.equal(store.dispatchResultForSpace(1,id),null);
  assert.equal(await dispatch.refreshReport(1,record.anchor),"no-result");
  assert.equal(endedEntries().length,1);
});
