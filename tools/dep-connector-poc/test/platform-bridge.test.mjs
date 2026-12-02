// Synthetic bridge test: no deployed Vika or real secrets.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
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
  const files=readdirSync(join(data,"dep-state","queue"));
  assert.equal(files.length,1);
  assert.equal(JSON.parse(readFileSync(join(data,"dep-state","queue",files[0]),"utf8")).id,"dep-task-"+key+"-a1");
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
