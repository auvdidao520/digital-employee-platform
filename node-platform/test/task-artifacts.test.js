import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { artifactDigest, artifactId } from "../../tools/dep-connector-poc/output-artifacts.mjs";

test("only exact final-report publications download through the original owner and runtime", {skip:process.platform!=="linux"}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),"dep-output-"));
  const workspaceParent=join(dir,"workspace-parent"),workspace=join(workspaceParent,"workspace");
  const workdir=join(workspace,"tasks","t1"),published=join(workdir,"dep-exports");
  mkdirSync(published,{recursive:true});
  const contents=Buffer.from("仅这条记录可下载\n");
  const sha=artifactDigest(contents), id=artifactId("result.txt",sha);
  writeFileSync(join(published,"result.txt"),contents);
  writeFileSync(join(dir,"outside.txt"),contents);
  symlinkSync(join(dir,"outside.txt"),join(published,"outside.txt"));
  linkSync(join(dir,"outside.txt"),join(published,"linked.txt"));
  writeFileSync(join(published,"earlier.txt"),contents);
  const marker=name=>"[[dep-output:"+name+" sha256="+sha+"]]";
  const summary="工作已完成";
  const draft=[marker("result.txt"),marker("outside.txt"),marker("linked.txt"),marker("../outside.txt")].join("\n");
  const token=randomBytes(32).toString("base64url"),binding=randomUUID();
  writeFileSync(join(dir,".dep-binding-id"),binding,{mode:0o600});
  const free=createServer().listen(0,"127.0.0.1");
  await once(free,"listening");
  const bridgePort=free.address().port;
  await new Promise(resolve=>free.close(resolve));
  const store=openStore(join(dir,"platform.sqlite"));
  t.after(()=>store.close());
  const owners=["alpha-out","bravo-out"].map((username,index)=>{
    assert.ok(store.createAccount(username,username,{salt:randomBytes(16),hash:randomBytes(64)}));
    assert.ok(store.registerMember(username,"employee","Fixture","fixture-output-"+index));
    return { principal:{spaceId:index+1,accountId:index+1,username,displayName:username},
      session:randomBytes(32).toString("base64url") };
  });
  const approval={spaceId:1,memberId:1,generation:1,bindingKey:"fixture-output-0",port:bridgePort,expectedBinding:binding,token};
  const {intent}=store.recordDispatchIntent(1,{memberId:1,requestId:randomUUID(),title:"Test output",instruction:"Synthetic"},approval);
  const proof={intentId:intent.id,bindingGeneration:1,attemptKey:intent.attemptKey,bridgeBinding:binding};
  assert.equal(store.recordDispatchAcceptance(1,proof),"recorded");
  assert.equal(store.recordDispatchResult(1,proof,{state:"result",taskId:"t1",round:2,reportId:2,summary,draft}),"recorded");
  const [{anchor}]=store.conversationsForSpace(1);
  const native=new DatabaseSync(join(dir,"superagent.sqlite3"));
  try{
    native.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT, summary TEXT, question TEXT, draft TEXT, runtime TEXT,
        origin_source TEXT, origin_event TEXT, created_at_ms INTEGER, workdir TEXT, artifacts_json TEXT);
      CREATE TABLE task_rounds(task_id TEXT, round INTEGER, origin_source TEXT, origin_event TEXT, ended_at_ms INTEGER, outcome TEXT);
      CREATE TABLE task_reports(id INTEGER PRIMARY KEY, task_id TEXT, round INTEGER, state TEXT, summary TEXT, draft TEXT);
      CREATE TABLE task_report_deliveries(report_id INTEGER PRIMARY KEY, while_working INTEGER, settled_by TEXT);
    `);
    native.prepare("INSERT INTO tasks VALUES('t1','done','','','', 'pi','dep','prior',1,?,?)").run(workdir,
      JSON.stringify([join(dir,"outside.txt"),join(published,"earlier.txt")]));
    const rounds=native.prepare("INSERT INTO task_rounds VALUES('t1',?,'dep',?,1,'done')");
    rounds.run(1,"prior");
    rounds.run(2,"dep-task-"+intent.attemptKey+"-a1");
    const reports=native.prepare("INSERT INTO task_reports VALUES(?,'t1',?,'done',?,?)");
    reports.run(1,1,"prior report",marker("earlier.txt"));
    reports.run(2,2,summary,draft);
    native.exec("INSERT INTO task_report_deliveries VALUES(1,0,NULL),(2,0,NULL)");
  } finally{native.close();}
  const child=spawn(process.execPath,[new URL("../../tools/dep-connector-poc/platform-bridge.mjs",import.meta.url).pathname],{
    env:{ ...process.env,DEP_RUNTIME_DATA:dir,DEP_ARTIFACT_WORKSPACE:workspace,DEP_BRIDGE_PORT:String(bridgePort),DEP_BRIDGE_TOKEN:token },
    stdio:["ignore","ignore","pipe"]
  });
  let errorOutput="";
  child.stderr.on("data",chunk=>errorOutput+=chunk);
  const exited=once(child,"exit");
  t.after(async()=>{if(child.exitCode===null)child.kill();await exited;rmSync(dir,{recursive:true,force:true});});
  const bridge="http://127.0.0.1:"+bridgePort+"/work-order-artifacts/"+intent.attemptKey;
  let unauthorized;
  for(let i=0;i<80;i++){
    unauthorized=await fetch(bridge).catch(()=>null);
    if(unauthorized||child.exitCode!==null)break;
    await delay(20);
  }
  assert.equal(unauthorized?.status,401,errorOutput);
  assert.equal((await fetch(bridge,{headers:{Authorization:"Bearer "+token,"x-dep-binding":randomUUID()}})).status,409);
  const sessions=new Map(owners.map(owner=>[tokenDigest(owner.session),owner.principal]));
  const app=createPlatformServer({...store,principalForSession:digest=>sessions.get(digest)},[approval],null,[],{artifactArchiveEnabled:true});
  await once(app.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const port=app.address().port,base="http://127.0.0.1:"+port;
  const get=(p,owner=owners[0])=>fetch(base+p,{headers:{Cookie:sessionCookieName(port)+"="+owner.session},redirect:"manual"});
  const details="/tasks/detail?"+new URLSearchParams({anchor,triage:"ended"});
  const listing="/tasks/artifacts?"+new URLSearchParams({anchor,triage:"ended"});
  assert.match(await (await get(details)).text(),/查看交付文件/);
  const listed=await get(listing);
  assert.equal(listed.status,200);
  const page=await listed.text();
  assert.match(page,/result\.txt/);
  assert.match(page,/triage=ended">返回原工单/);
  assert.doesNotMatch(page,/earlier|outside|linked|dep-exports|\[\[dep-output/);
  const downloaded=await get(listing+"&file="+id);
  assert.equal(downloaded.status,200);
  assert.equal(downloaded.headers.get("Content-Disposition"),'attachment; filename="result.txt"');
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),contents);
  assert.ok(store.setMemberDispatchPaused(owners[0].principal,1,1,true,Date.now()));
  assert.equal(store.rotateEmployeeBinding(owners[0].principal.username,1,1,"artifact-unsafe-rotation").state,"has-live-attachments");
  const stillAvailable=await get(listing+"&file="+id);
  assert.equal(stillAvailable.status,200);
  assert.deepEqual(Buffer.from(await stillAvailable.arrayBuffer()),contents);

  assert.equal((await get(listing+"&file="+id,owners[1])).status,404);
  assert.equal((await get(listing+"&file="+artifactId("outside.txt",sha))).status,404);
  assert.equal((await get(listing+"&file="+artifactId("earlier.txt",sha))).status,404);
  assert.equal((await get(listing+"&file="+artifactId("linked.txt",sha))).status,404);
  const shifted = new DatabaseSync(join(dir,"superagent.sqlite3"));
  try {
    shifted.exec("UPDATE task_reports SET id=3 WHERE id=2; UPDATE task_report_deliveries SET report_id=3 WHERE report_id=2;");
    assert.equal((await get(listing+"&file="+id)).status,503);
    shifted.exec("UPDATE task_reports SET id=2 WHERE id=3; UPDATE task_report_deliveries SET report_id=2 WHERE report_id=3;");
  } finally { shifted.close(); }
  const moved=join(workdir,"moved-export");
  renameSync(published,moved);
  symlinkSync(moved,published);
  assert.equal((await get(listing+"&file="+id)).status,404);
  rmSync(published);
  renameSync(moved,published);
  const movedParent=join(dir,"moved-parent");
  renameSync(workspaceParent,movedParent);
  const replacement=join(dir,"replacement-parent");
  const fakeExports=join(replacement,"workspace","tasks","t1","dep-exports");
  mkdirSync(fakeExports,{recursive:true});
  writeFileSync(join(fakeExports,"result.txt"),contents);
  symlinkSync(replacement,workspaceParent);
  const pinnedPath=join(movedParent,"workspace","tasks","t1","dep-exports","result.txt");
  writeFileSync(pinnedPath,"The original workspace's file is now different");
  assert.equal((await get(listing+"&file="+id)).status,404); // Matching bytes in the replacement root cannot qualify.
  assert.match(await (await get(listing)).text(),/没有已核验的下载文件/);
  writeFileSync(pinnedPath,contents);
  rmSync(join(fakeExports,"result.txt"));
  const originalOnly=await get(listing+"&file="+id);
  assert.equal(originalOnly.status,200);
  assert.deepEqual(Buffer.from(await originalOnly.arrayBuffer()),contents);
  const copy=()=>fetch(base+"/tasks/artifacts/archive",{method:"POST",redirect:"manual",
    headers:{Cookie:sessionCookieName(port)+"="+owners[0].session,Origin:base},
    body:new URLSearchParams({anchor,triage:"ended"})});
  assert.equal((await copy()).status,503,"one missing or invalid file makes the entire copy fail");
  assert.equal(store.deliveryArchiveForSpace(1,intent.id,null),null);
  for(const name of ["outside.txt","linked.txt"]){
    const path=join(dirname(pinnedPath),name);
    rmSync(path);
    writeFileSync(path,contents);
  }
  const saved=await copy();
  assert.equal(saved.status,303);
  assert.equal(saved.headers.get("location"),listing);
  assert.match(await (await get(listing)).text(),/已保存平台副本/);
  assert.deepEqual(store.rotateEmployeeBinding(owners[0].principal.username,1,1,"saved-rotation-proof"),
    {state:"pending_verification",generation:2});
  child.kill();
  await exited;
  const archivedOnly=await get(listing+"&file="+id);
  assert.equal(archivedOnly.status,200);
  assert.deepEqual(Buffer.from(await archivedOnly.arrayBuffer()),contents);

});
