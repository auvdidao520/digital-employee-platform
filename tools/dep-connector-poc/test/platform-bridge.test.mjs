// Synthetic bridge test: no deployed Vika or real secrets.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
const data=mkdtempSync(join(tmpdir(),"dep-bridge-"));
const db=new DatabaseSync(join(data,"superagent.sqlite3"));
db.exec("CREATE TABLE tasks(id TEXT,status TEXT,summary TEXT,question TEXT,draft TEXT,runtime TEXT,origin_source TEXT,origin_event TEXT,created_at_ms INTEGER)");
const token="synthetic-test-token-not-a-production-secret";
const engine=createServer((req,res)=>{res.setHeader("Content-Type","application/json");res.end(JSON.stringify({connectors:{dep:{running:true}}}));});
engine.listen(0,"127.0.0.1");await once(engine,"listening");
const probe=createServer();probe.listen(0,"127.0.0.1");await once(probe,"listening");
const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
const url="http://127.0.0.1:"+port;
const child=spawn(process.execPath,["platform-bridge.mjs"],{env:{...process.env,DEP_RUNTIME_DATA:data,DEP_BRIDGE_TOKEN:token,DEP_BRIDGE_PORT:String(port),DEP_ENGINE_URL:"http://127.0.0.1:"+engine.address().port},stdio:["ignore","ignore","pipe"]});
let stderr="";child.stderr.on("data",d=>stderr+=d);
try {
  let health;
  for(let i=0;i<100;i++){
    try {health=await fetch(url+"/health");break;} catch(e){await new Promise(resolve=>setTimeout(resolve,50));}
  }
  assert.ok(health,"bridge failed to start "+stderr);
  assert.equal(health.status,401);
  const auth={Authorization:"Bearer "+token};
  const ready=await fetch(url+"/health",{headers:auth});
  assert.equal(ready.status,200);
  const {binding}=await ready.json();
  const key="101-"+randomUUID(),payload={key,title:"synthetic",text:"compute"};
  const headers={...auth,"X-DEP-Binding":binding,"Content-Type":"application/json"};
  const post=(body,h=headers)=>fetch(url+"/work-orders",{method:"POST",headers:h,body:JSON.stringify(body)});
  assert.equal((await post(payload,{...headers,"X-DEP-Binding":randomUUID()})).status,409);
  assert.equal((await post(payload)).status,202);
  assert.equal((await post(payload)).status,202);
  assert.equal((await post({...payload,text:"different"})).status,409);
  const stateDir = join(data, "dep-state");
  const queueDir = join(stateDir, "queue");
  const files = readdirSync(queueDir);
  assert.equal(files.length, 1);
  const modernEnvelope = JSON.parse(readFileSync(join(queueDir, files[0]), "utf8"));
  assert.equal(modernEnvelope.id, "dep-task-" + key + "-a1");

  const legacyKey = "102-" + randomUUID();
  const legacyOrder = { key: legacyKey, title: "Monthly stock check", text: "Count the office supplies." };
  const legacyEnvelope = {
    ...modernEnvelope,
    id: "dep-task-" + legacyKey + "-a1",
    subject: { ...modernEnvelope.subject, id: legacyKey },
    content: { ...modernEnvelope.content, title: legacyOrder.title, text: legacyOrder.text },
    reply_route: { ...modernEnvelope.reply_route, input: { message_id: legacyKey + ":a1" } },
  };
  const legacyQueue = join(stateDir, "queue.json");
  const claimedQueue = join(stateDir, "queue.json.processing-100-1");
  writeFileSync(legacyQueue, JSON.stringify([legacyEnvelope]));

  async function checkLegacyRetry() {
    const conflict = await post({ ...legacyOrder, text: "Count the warehouse supplies." });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).queued, undefined);

    const duplicate = await post(legacyOrder);
    assert.equal(duplicate.status, 202);
    assert.deepEqual(await duplicate.json(), { queued: true, binding, key: legacyKey });
    assert.deepEqual(readdirSync(queueDir), files);
  }

  await checkLegacyRetry();
  renameSync(legacyQueue, claimedQueue);
  await checkLegacyRetry();

  // Broken state cannot prove that the requested payload was accepted.
  for (const legacy of ["{", "{}", JSON.stringify([{ id: legacyEnvelope.id }])]) {
    writeFileSync(claimedQueue, legacy);
    const unknown = await post(legacyOrder);
    assert.equal(unknown.status, 503);
    assert.equal((await unknown.json()).queued, undefined);
    assert.equal(readFileSync(claimedQueue, "utf8"), legacy);
    assert.deepEqual(readdirSync(queueDir), files);
  }

  // The connector persists the original envelope before removing its claimed file.
  writeFileSync(join(stateDir, "state.json"), JSON.stringify({
    events: { [legacyEnvelope.id]: { envelope: legacyEnvelope } }, deliveries: {}
  }));
  rmSync(claimedQueue);
  await checkLegacyRetry();

  const attachmentKey = "103-" + randomUUID();
  const bytes = Buffer.from("private text attachment");
  const withAttachment = {
    key: attachmentKey, title: "attachment", text: "examine",
    attachment: { name: "file.txt", content: bytes.toString("base64") }
  };
  const postFile = body => fetch(url + "/work-orders/text-attachment", {
    method: "POST", headers, body: JSON.stringify(body)
  });
  const response = await postFile(withAttachment);
  assert.equal(response.status, 202);
  const receipt = await response.json();
  const filePath = join(stateDir, "attachments", attachmentKey + ".txt");
  assert.deepEqual(readFileSync(filePath), bytes);
  const envelopeName = "dep-task-" + attachmentKey + "-a1.json";
  const envelopePath = join(queueDir, envelopeName);
  const preserved = readFileSync(envelopePath);
  // Pending queue and consumed ledger are distinct authoritative states.
  rmSync(filePath);
  assert.equal((await postFile({ ...withAttachment, text: "different" })).status, 409);
  assert.throws(() => readFileSync(filePath), { code: "ENOENT" });
  const pendingRetry = await postFile(withAttachment);
  assert.equal(pendingRetry.status, 202);
  assert.deepEqual(await pendingRetry.json(), receipt);
  assert.deepEqual(readFileSync(filePath), bytes);
  assert.deepEqual(readFileSync(envelopePath), preserved);
  const statePath = join(stateDir, "state.json");
  const committed = JSON.parse(readFileSync(statePath, "utf8"));
  const accepted = JSON.parse(preserved);
  committed.events[accepted.id] = { envelope: accepted };
  writeFileSync(statePath, JSON.stringify(committed));
  rmSync(envelopePath);
  rmSync(filePath);
  const acceptedRetry = await postFile(withAttachment);
  assert.equal(acceptedRetry.status, 202);
  assert.deepEqual(await acceptedRetry.json(), receipt);
  assert.deepEqual(readFileSync(filePath), bytes);
  assert.deepEqual(readdirSync(queueDir), files);
  writeFileSync(filePath, Buffer.alloc(bytes.length, 0x21));
  assert.equal((await postFile(withAttachment)).status, 503);
  assert.deepEqual(readFileSync(filePath), Buffer.alloc(bytes.length, 0x21));
  assert.deepEqual(readdirSync(queueDir), files);

  const invalidInput = await fetch(url + "/work-orders", { method: "POST", headers, body: "{" });
  assert.equal(invalidInput.status, 400);
  db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?)").run("t1","done","test",null,"43","fake","dep","dep-task-"+key+"-a1",Date.now());
  db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?)").run("stale","done","test",null,"old","fake","dep","dep-task-101-a1",Date.now());
  const observed=await fetch(url+"/work-orders/"+key,{headers});
  const result=await observed.json();
  assert.equal(result.orders.length,1);assert.equal(result.orders[0].id,"t1");assert.equal(result.delivered.length,0);
  assert.equal((await fetch(url+"/work-orders/"+key,{headers:auth})).status,409);
  console.log("bridge authorization, generation, idempotency, synthetic order correlation: PASS");
} finally {
  if(child.exitCode===null && child.signalCode===null){child.kill();await once(child,"exit").catch(()=>{});}
  engine.close();db.close();rmSync(data,{recursive:true,force:true});
}
