import { spawnSync } from "node:child_process";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomBytes,randomUUID } from "node:crypto";
import { test } from "node:test";
import { openStore } from "../src/store.js";

test("host rotation requires a paused original generation with fully accounted work and never reuses a binding",t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  for(const username of ["alpha","bravo"]){
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
  }
  assert.ok(store.registerMember("alpha","employee","A","a-worker"));
  assert.ok(store.registerMember("bravo","employee","B","b-worker"));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"a-worker",port:31000,expectedBinding:randomUUID()};
  const input={memberId:1,title:"Fixture",instruction:"Fixture",requestId:randomUUID()};
  const {intent}=store.recordDispatchIntent(1,input,approval);
  const party={spaceId:1,accountId:1};
  const next=()=>store.rotateEmployeeBinding("alpha",1,1,"a-replacement");
  assert.equal(store.rotateEmployeeBinding("bravo",1,1,"a-foreign").state,"stale");
  assert.equal(next().state,"must-pause");
  assert.ok(store.setMemberDispatchPaused(party,1,1,true,Date.now()));
  assert.equal(next().state,"unresolved");
  const evidence={intentId:intent.id,attemptKey:intent.attemptKey,bindingGeneration:1,bridgeBinding:approval.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,evidence),"recorded");
  assert.ok(store.recordDispatchTerminalObservation(1,evidence,"ended-without-result",Date.now()));
  assert.equal(next().state,"unresolved","late report still possible");
  assert.equal(store.recordDispatchResult(1,evidence,{
    state:"result",taskId:"t1",round:1,reportId:1,summary:"Old result",draft:"Old verified result remains"
  }),"recorded");
  assert.equal(store.rotateEmployeeBinding("alpha",1,1,"b-worker").state,"binding-already-used");
  assert.deepEqual(next(),{state:"pending_verification",generation:2});
  assert.equal(next().state,"stale");
  assert.deepEqual(store.dispatchBindingsForSpace(1).map(row=>[row.generation,row.bindingKey]),[[2,"a-replacement"]]);
  assert.equal(store.recordDispatchIntent(1,{...input,requestId:randomUUID()},approval).state,"target-unavailable");
  assert.equal(store.dispatchResultForSpace(1,intent.id).summary,"Old result");
});


test("the Node host command keeps the moved generation pending after restart",t=>{
  const folder=mkdtempSync(join(tmpdir(),"dep-rotation-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const file=join(folder,"isolated.sqlite");
  const cli=fileURLToPath(new URL("../src/main.js",import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[cli,"rotate-employee-binding",...args],{
    env:{...process.env,DEP_NODE_DB:file},encoding:"utf8",timeout:5_000
  });
  const old=openStore(file);
  try{
    for(const username of ["alpha","bravo"]){
      assert.ok(old.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    }
    assert.ok(old.registerMember("alpha","employee","A worker","old-alpha"));
    assert.ok(old.registerMember("bravo","employee","B worker","old-bravo"));
    assert.equal(run("alpha","1","1","new-alpha").status,1);
    assert.ok(old.setMemberDispatchPaused({spaceId:1,accountId:1},1,1,true,Date.now()));
  } finally {old.close();}
  assert.equal(run("bravo","1","1","bad-bravo").status,1);
  assert.equal(run("alpha","1","2","wrong-generation").status,1);
  const success=run("alpha","1","1","new-alpha");
  assert.equal(success.status,0,success.stderr);
  assert.deepEqual(JSON.parse(success.stdout),{state:"pending_verification",generation:2});
  assert.equal(run("alpha","1","1","duplicate-alpha").status,1);
  const after=openStore(file);
  try{
    assert.deepEqual(after.dispatchBindingsForSpace(1).map(row=>[row.generation,row.bindingKey]),[[2,"new-alpha"]]);
    assert.deepEqual(after.dispatchBindingsForSpace(2).map(row=>[row.generation,row.bindingKey]),[[1,"old-bravo"]]);
    assert.ok(after.isDispatchPaused(1,1,1));
    assert.ok(!after.isDispatchPaused(1,1,2));
  } finally {after.close();}
});


test("refuses to retire a binding that is still the only authorized source of a published file",t=>{
  const store=openStore(":memory:");
  t.after(()=>store.close());
  assert.ok(store.createAccount("alpha","Alpha",{salt:randomBytes(16),hash:randomBytes(64)}));
  assert.ok(store.registerMember("alpha","employee","Writer","original"));
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"original",port:31000,expectedBinding:randomUUID()};
  const {intent}=store.recordDispatchIntent(1,{memberId:1,title:"Fixture",instruction:"Fixture",requestId:randomUUID()},approval);
  const proof={intentId:intent.id,attemptKey:intent.attemptKey,bindingGeneration:1,bridgeBinding:approval.expectedBinding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t9",round:1,reportId:1,summary:"Published fixture",
    draft:"[[dep-output:receipt.txt sha256="+"0".repeat(64)+"]]"}),"recorded");
  assert.ok(store.setMemberDispatchPaused({spaceId:1,accountId:1},1,1,true,Date.now()));
  assert.equal(store.rotateEmployeeBinding("alpha",1,1,"replacement").state,"has-live-attachments");
  assert.equal(store.dispatchBindingsForSpace(1)[0].generation,1);
  assert.equal(store.dispatchReportDestination(1,intent.id).bridgeBinding,approval.expectedBinding);
});
