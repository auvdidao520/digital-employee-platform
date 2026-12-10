import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { parseKnowledgeImport } from "../src/knowledge-imports.js";

test("import validates bounded text without relying on a filename path", () => {
  for (const [name, bytes] of [["data.pdf", Buffer.from("fake")], ["../a.txt", Buffer.from("fake")],
    ["a.md", Buffer.from([255])], ["a.md", Buffer.alloc(4097,65)], ["a.md", Buffer.alloc(1)]]) {
    assert.equal(parseKnowledgeImport(name,bytes),null);
  }
  assert.deepEqual(parseKnowledgeImport("资料.txt",Buffer.from("草稿 \n")), { name:"资料.txt", body:"草稿 \n", extension:"txt" });
});

test("import tickets are scoped, immutable and independently retryable after failure, restart or tenancy change", async t => {
  const dir = await mkdtemp(join(tmpdir(),"dep-import-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file = join(dir,"data.sqlite");
  const proofA = { scope: "space A", target: "authorization fingerprint for A" };
  const proofB = { scope: "space B", target: "authorization fingerprint for B" };
  const rotated = { ...proofA, target: "rotated authorization fingerprint for A" };
  const upload = parseKnowledgeImport("same.md",Buffer.from("a text"));
  const ticket = randomUUID();
  let store = openStore(file);
  let a,b;
  try {
    for (const name of ["space.a","space.b"]) assert.equal(store.createAccount(name,name,{salt:Buffer.alloc(16),hash:Buffer.alloc(32)}),true);
    a = store.beginKnowledgeImport(1,ticket,upload,1,proofA);
    b = store.beginKnowledgeImport(2,ticket,upload,2,proofB);
    assert.equal(a.state,"processing");
    assert.equal(b.state,"processing");
    assert.notEqual(a.file,b.file);
    assert.deepEqual(store.beginKnowledgeImport(1,ticket,upload,3,proofA),{state:"saved"});
    assert.deepEqual(store.beginKnowledgeImport(1,ticket,{...upload,body:"changed"},3,proofA),{state:"conflict"});
    assert.equal(store.retryKnowledgeImport(1,ticket,4,proofA.target),null);
    assert.equal(store.publishedKnowledgeTitle(1,a.file,proofA.scope),null);
    assert.equal(store.finishKnowledgeImport(2,ticket,a.lease,"indexed"),false);
    assert.equal(store.finishKnowledgeImport(2,ticket,b.lease,"failed"),true);
  } finally { store.close(); }
  store = openStore(file);
  try {
    const stale = 30_002;
    assert.equal(store.knowledgeImportForSpace(1,ticket,stale,proofA).state,"uncertain");
    assert.equal(store.retryKnowledgeImport(1,ticket,stale,proofB.target),null);
    const retry = store.retryKnowledgeImport(1,ticket,stale,proofA.target);
    assert.equal(retry.file,a.file);
    assert.equal(retry.body,a.body);
    assert.equal(store.finishKnowledgeImport(1,ticket,a.lease,"indexed"),false);
    assert.equal(store.finishKnowledgeImport(1,ticket,retry.lease,"indexed"),true);
    assert.equal(store.publishedKnowledgeTitle(1,a.file,proofA.scope),"same.md");
    assert.equal(store.knowledgeImportForSpace(1,ticket,stale,rotated).state,"indexed");
    assert.equal(store.knowledgeImportsForSpace(1,stale,rotated).length,1);
    assert.equal(store.publishedKnowledgeTitle(2,a.file,proofA.scope),null);
    const interrupted = randomUUID();
    const late = store.beginKnowledgeImport(1,interrupted,upload,stale,proofA);
    assert.equal(store.finishKnowledgeImport(1,interrupted,late.lease,"uncertain"),true);
    assert.equal(store.knowledgeImportForSpace(1,interrupted,stale + 1,proofA).mayRetry,false);
    assert.equal(store.retryKnowledgeImport(1,interrupted,stale + 1,proofA.target),null);
    assert.equal(store.knowledgeImportForSpace(1,interrupted,stale + 30_000,proofA).mayRetry,true);
    assert.equal(store.retryKnowledgeImport(1,interrupted,stale + 30_000,rotated.target),null);
    assert.equal(store.retryKnowledgeImport(1,interrupted,stale + 30_000,proofA.target).file,late.file);
    assert.equal(store.publishedKnowledgeTitle(1,a.file,proofB.scope),null);
    assert.equal(store.knowledgeImportsForSpace(2,stale,proofB)[0].state,"failed");
    assert.equal(store.retryKnowledgeImport(1,ticket,stale,proofA.target),null);
  } finally { store.close(); }
});

test("HTTP multipart import retries the exact reserved file and rejects other spaces", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { createPlatformServer } = await import("../src/server.js");
  const { createToken, sessionCookieName, tokenDigest } = await import("../src/auth.js");
  const dir = await mkdtemp(join(tmpdir(), "dep-import-web-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = openStore(join(dir, "fixture.db"));
  t.after(() => store.close());
  const users = ["alice", "bob", "reviewer"].map((username, index) =>
    ({ username, displayName: username, accountId: index + 1, spaceId: index + 1, token: createToken() }));
  for (const {username} of users) assert.equal(store.createAccount(username, username, {salt:Buffer.alloc(16),hash:Buffer.alloc(32)}), true);
  const calls = [];
  let succeed = false;
  const keys = new Map([["key-alice", "alice"], ["key-bob", "bob"]]);
  const fixture = createServer(async (request, response) => {
    const user = keys.get(request.headers["x-api-key"]);
    assert.ok(user);
    const send = (code, value) => response.writeHead(code, {"Content-Type":"application/json"}).end(JSON.stringify(value));
    if (request.url === "/health") return send(200, {status:"ok",healthy:true,auth_mode:"api_key",role:"user",account_id:"test",user_id:user});
    assert.equal(request.url,"/api/v1/content/write");
    let source = "";
    for await (const chunk of request) source += chunk;
    const data = JSON.parse(source);
    calls.push(data);
    if (!succeed) return send(500,{status:"error"});
    return send(200,{status:"ok",result:{uri:data.uri,vector_status:"complete",content_updated:true}});
  });
  async function listen(server) {
    await once(server.listen(0,"127.0.0.1"),"listening");
    t.after(()=>new Promise(resolve=>server.close(resolve)));
  }
  await listen(fixture);
  const sessions = new Map(users.map(user => [tokenDigest(user.token),user]));
  const app = createPlatformServer({ ...store, principalForSession: digest => sessions.get(digest) }, [],
    { port:fixture.address().port, spaces:[
      {spaceId:1,account:"test",user:"alice",apiKey:"key-alice",allowImport:true},
      {spaceId:2,account:"test",user:"bob",apiKey:"key-bob",allowImport:true}
    ]});
  await listen(app);
  const base = "http://127.0.0.1:" + app.address().port;
  const [alice,bob,reviewer] = users;
  const endpoint = "/knowledge/import";
  const cookie = user => sessionCookieName(app.address().port)+"="+user.token;
  const get = (url, user) => fetch(base+url,{headers:{Cookie:cookie(user)},redirect:"manual"});
  const post = (url,user,body) => fetch(base+url,{method:"POST",headers:{Cookie:cookie(user),Origin:base},body,redirect:"manual"});
  function file(ticket, body = "alice original") {
    const data = new FormData();
    data.set("ticket",ticket);
    data.set("file",new File([body],"same.md",{type:"text/markdown"}));
    return data;
  }
  const ticket = randomUUID();
  assert.equal((await get(endpoint,reviewer)).status,403);
  assert.equal((await post(endpoint,reviewer,file(ticket))).status,403);
  assert.equal(calls.length,0);
  const result = await post(endpoint,alice,file(ticket));
  assert.equal(result.status,303);
  const details = result.headers.get("Location");
  assert.match(await (await get(details,alice)).text(),/导入未确认，可重试/);
  assert.equal((await get(details,bob)).status,404);
  assert.equal((await post(endpoint,bob,file(ticket,"bob original"))).status,303);
  assert.equal((await post(endpoint,alice,file(ticket,"changed"))).status,409);
  assert.equal((await post(endpoint,alice,file(ticket))).status,303);
  assert.equal(calls.length,2);
  succeed = true;
  const retry = await post(endpoint+"/retry",alice,new URLSearchParams({ticket}));
  assert.equal(retry.status,303);
  assert.equal(retry.headers.get("Location"),details);
  assert.deepEqual(calls[2],calls[0]);
  assert.notEqual(calls[1].uri,calls[0].uri);
  assert.match(calls[0].uri,/user\/alice/);
  assert.match(calls[1].uri,/user\/bob/);
  assert.match(await (await get(details,alice)).text(),/已导入并建索引/);
  assert.match(await (await get(details,bob)).text(),/导入未确认，可重试/);
  assert.equal((await post(endpoint+"/retry",alice,new URLSearchParams({ticket}))).status,303);
  assert.equal(calls.length,3);
});

test("a delayed OpenViking receipt is unknown, not a completed or immediately retryable import", { timeout: 17_000 }, async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { createPrivateKnowledge } = await import("../src/private-knowledge.js");
  let requests = 0;
  const fixture = createServer((request, response) => {
    if (request.url === "/health") return response.end(JSON.stringify({
      status:"ok", healthy:true, auth_mode:"api_key", role:"user", account_id:"test", user_id:"fixture"
    }));
    assert.equal(request.url,"/api/v1/content/write");
    requests++;
    request.resume();
    const timer = setTimeout(() => response.end('{"status":"ok"}'), 13_000);
    response.once("close", () => clearTimeout(timer));
  });
  await once(fixture.listen(0,"127.0.0.1"),"listening");
  t.after(() => new Promise(resolve => fixture.close(resolve)));
  const adapter = createPrivateKnowledge({port:fixture.address().port, spaces:[
    {spaceId:1, account:"test", user:"fixture", apiKey:"synthetic-test-key", allowImport:true}
  ]});
  const result = await adapter.write(1,"fixture.md","text",adapter.bindingForSpace(1).target);
  assert.equal(result.state,"uncertain");
  assert.equal(requests,1);
});
