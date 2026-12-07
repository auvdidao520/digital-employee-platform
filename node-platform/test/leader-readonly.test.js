import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { readLeaderAccess } from "../src/leader-readonly.js";

test("leader MCP credentials cannot be reused for two owners or read from an open file", async t => {
  const folder = await mkdtemp(join(tmpdir(),"dep-leader-config-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,"leader.json");
  const row={spaceId:1,memberId:1,generation:1,bindingKey:"leader-a",token:randomBytes(35).toString("base64url")};
  await writeFile(file,JSON.stringify([row]),{mode:0o644});
  assert.throws(()=>readLeaderAccess(file),/需要独立凭据/);
  await rm(file);
  await writeFile(file,JSON.stringify([row]),{mode:0o600});
  assert.deepEqual(readLeaderAccess(file),[row]);
  await writeFile(file,JSON.stringify([row,{...row,spaceId:2,memberId:2,bindingKey:"leader-b"}]));
  assert.throws(()=>readLeaderAccess(file),/需要独立凭据/);
});

test("leader read-only MCP calls the bound space, rejects worker identities and checks current generation", async t => {
  const folder=await mkdtemp(join(tmpdir(),"dep-leader-roster-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,"platform.sqlite");
  const store=openStore(file);
  t.after(()=>store.close());
  for(const username of ["alpha.owner","bravo.owner"])assert.equal(store.createAccount(username,username,{salt:Buffer.alloc(16),hash:Buffer.alloc(32)}),true);
  for(const [owner,role,name,binding] of [
    ["alpha.owner","leader","Leader alpha","leader-alpha"],["alpha.owner","employee","One worker","worker-alpha"],
    ["bravo.owner","leader","Leader bravo","leader-bravo"],["bravo.owner","employee","Private second owner","worker-bravo"]
  ])assert.equal(store.registerMember(owner,role,name,binding),true);
  const leaderToken=randomBytes(35).toString("base64url"), wrongRole=randomBytes(35).toString("base64url");
  const approval={spaceId:1,memberId:2,generation:1,bindingKey:"worker-alpha",port:32001,
    token:randomBytes(35).toString("hex"),expectedBinding:randomUUID()};
  const leader = {spaceId:1,memberId:1,generation:1,bindingKey:"leader-alpha",token:leaderToken};
  assert.throws(() => createPlatformServer(store,[approval],null,[{...leader,token:approval.token}]),
    /不得复用员工桥接或知识库凭据/);
  assert.throws(() => createPlatformServer(store,[],{port:3000,spaces:[{spaceId:2,user:"bravo",account:"ov",apiKey:leaderToken}]},[leader]),
    /不得复用员工桥接或知识库凭据/);
  const server=createPlatformServer(store,[approval],null,[
    leader,
    {spaceId:2,memberId:4,generation:1,bindingKey:"worker-bravo",token:wrongRole}
  ]);
  await once(server.listen(0,"127.0.0.1"),"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  const root="http://127.0.0.1:"+port+"/api/leader/employees";
  const list=(token,suffix="")=>fetch(root+suffix,{headers:token?{Authorization:"Bearer "+token}:{}});
  assert.equal((await list()).status,401);
  assert.equal((await list(wrongRole)).status,403);
  assert.equal((await list(approval.token)).status,401);
  assert.equal((await list(leaderToken,"?spaceId=2")).status,400);
  const response=await list(leaderToken);
  assert.equal(response.status,200);
  const bag=await response.json();
  assert.deepEqual(bag,{employees:[{id:2,name:"One worker",dispatchEligible:true}]});

  const script=fileURLToPath(new URL("../../tools/dep-leader-poc/leader-mcp.mjs",import.meta.url));
  const child=spawn(process.execPath,[script],{env:{DEP_LEADER_TOOL_PORT:String(port),DEP_LEADER_TOOL_TOKEN:leaderToken},
    stdio:["pipe","pipe","ignore"]});
  const done=once(child,"exit");
  t.after(async()=>{child.stdin.end();await done;});
  const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let identifier=0;
  async function call(method,params) {
    const id=++identifier;
    child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
    const next=await reader.next();
    assert.equal(next.done,false);
    const reply=JSON.parse(next.value);
    assert.equal(reply.id,id);
    return reply;
  }
  assert.equal((await call("initialize",{})).result.serverInfo.name,"dep-leader-readonly");
  assert.deepEqual((await call("tools/list",{})).result.tools.map(tool=>tool.name),["list_employees", "get_dispatch_summary"]);
  assert.equal((await call("tools/call",{name:"list_employees",arguments:{spaceId:2}})).result.isError,true);
  const permitted=(await call("tools/call",{name:"list_employees",arguments:{}})).result;
  assert.deepEqual(JSON.parse(permitted.content[0].text),bag);

  const connection=new DatabaseSync(file);
  try { connection.exec("UPDATE vika_bindings SET state='archived' WHERE member_id=1;"); }
  finally {connection.close();}
  assert.equal((await list(leaderToken)).status,403);
  assert.equal((await call("tools/call",{name:"list_employees",arguments:{}})).result.isError,true);
});
