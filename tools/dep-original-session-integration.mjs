// Real Java servlet login + real Node upload/download. Only fresh loopback
// services and temporary databases are allowed; this tool takes no service URL.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createOriginalAppSessionVerifier } from "../node-platform/src/original-app-session.mjs";
import { passwordRecord } from "../node-platform/src/auth.js";
import { openStore } from "../node-platform/src/store.js";
import { createOriginalLeaderRoutes } from "../node-platform/src/original-leader-routes.mjs";
import { createOriginalUploadServer, originalUploadStore } from "../node-platform/src/original-upload.mjs";

if (process.argv.length !== 4) throw new Error("Usage: node tools/dep-original-session-integration.mjs TOMCAT_HOME WAR");
const [tomcat, war] = process.argv.slice(2).map(path => resolve(path));
const base = await mkdtemp(join(tmpdir(), "dep-original-session-real-"));
const contextPath = "/dep-ident-" + randomBytes(6).toString("hex");
const token = randomBytes(32).toString("base64url");
const lease = createServer();
await once(lease.listen(0, "127.0.0.1"), "listening");
const port = lease.address().port;
await new Promise(resolve => lease.close(resolve));
const origin = "http://127.0.0.1:" + port + contextPath;
const endpoint = "/api/internal/original-app/session";
let java, stopped, store, uploadServer, uploadDb, ownerDb, output = "";

async function stopUpload() {
  try {
    if (uploadServer?.listening) {
      await new Promise(resolve => {
        uploadServer.close(resolve);
        uploadServer.closeAllConnections();
      });
    }
  } finally {
    uploadServer = undefined;
    uploadDb?.close();
    uploadDb = undefined;
  }
}
try {
  for (const path of ["conf", "logs", "temp", "webapps", "work", "home"]) await mkdir(join(base, path));
  for (const name of ["catalina.properties", "context.xml", "web.xml", "logging.properties"]) {
    await cp(join(tomcat, "conf", name), join(base, "conf", name));
  }
  await writeFile(join(base, "conf", "server.xml"), `<?xml version="1.0" encoding="utf-8"?>
<Server port="-1">
 <Service name="Catalina">
  <Connector address="127.0.0.1" port="${port}" protocol="HTTP/1.1"/>
  <Engine name="Catalina" defaultHost="localhost">
   <Host name="localhost" appBase="webapps" unpackWARs="true" autoDeploy="false" deployOnStartup="true"/>
  </Engine>
 </Service>
</Server>`);
  const javaDb = join(base, "java.sqlite");
  await writeFile(join(base, "conf", "dep-vika.properties"), `jdbc.url=jdbc:sqlite:${javaDb}
vika.enabled=false
dep.vika.bridge-url=
dep.vika.bridge-token=
dep.vika.username=
`);
  await cp(war, join(base, "webapps", contextPath.slice(1) + ".war"));
  java = spawn(join(tomcat, "bin", "catalina.sh"), ["run"], {
    cwd: base,
    env: {
      PATH: process.env.PATH,
      ...(process.env.JAVA_HOME && { JAVA_HOME: process.env.JAVA_HOME }),
      HOME: join(base, "home"),
      CATALINA_HOME: tomcat,
      CATALINA_BASE: base,
      DEP_ORIGINAL_SESSION_PEER_TOKEN: token
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  stopped = once(java, "exit");
  for (const stream of [java.stdout, java.stderr]) stream.on("data", chunk => {
    output = (output + String(chunk)).slice(-20000);
  });
  const options = { redirect: "manual" };
  const readyLimit = Date.now() + 45_000;
  let ready = false;
  while (Date.now() < readyLimit && java.exitCode === null) {
    try {
      const r = await fetch(origin + "/login", { ...options, signal: AbortSignal.timeout(1500) });
      await r.arrayBuffer();
      if (r.ok) { ready = true; break; }
    } catch { /* The fresh servlet container is still loading. */ }
    await delay(250);
  }
  assert(ready, "isolated Java app never became ready");

  async function login(username) {
    const response = await fetch(origin + "/login", {
      ...options, method: "POST", body: new URLSearchParams({ username, password: "123456" })
    });
    assert.equal(response.status, 302);
    const cookie = response.headers.getSetCookie().find(value => value.startsWith("JSESSIONID="))?.split(";")[0];
    assert.match(cookie, /^JSESSIONID=[A-Za-z0-9_.-]+$/);
    return cookie;
  }
  const ownerA = await login("admin"), ownerB = await login("viewer"), ops = await login("opsadmin");
  assert.notEqual(ownerA, ownerB);
  assert.equal((await fetch(origin + endpoint, { ...options, headers: { Cookie: ownerA } })).status, 404);
  assert.equal((await fetch(origin + endpoint, {
    ...options, headers: { Cookie: ownerA, Authorization: "Bearer " + randomBytes(32).toString("base64url") }
  })).status, 404);
  const authorized = await fetch(origin + endpoint, {
    ...options, headers: { Cookie: ownerA, Authorization: "Bearer " + token }
  });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await authorized.json(), { code: 0, msg: "success", data: { subject: 1 } });
  const opsResponse = await fetch(origin + endpoint, {
    ...options, headers: { Cookie: ops, Authorization: "Bearer " + token }
  });
  assert.equal(opsResponse.status, 403);

  const ownerDbPath = join(base, "node.sqlite");
  store = openStore(ownerDbPath);
  // Node records are ownership identifiers only. Neither user ever logs into
  // Node; names deliberately differ and numbers are paired in reverse order.
  for (const name of ["internal.owner-b", "internal.owner-a"]) {
    assert.ok(store.createAccount(name, name, await passwordRecord(randomBytes(32).toString("base64url"))));
  }
  const internalA = { ...store.ownerPrincipalForAccount(2) };
  const internalB = { ...store.ownerPrincipalForAccount(1) };
  assert.notEqual(internalA.spaceId, internalB.spaceId);
  const config = {
    javaPort: port, contextPath, token, readCurrentOwner: store.ownerPrincipalForAccount,
    pairs: [{ legacySubject: 1, ...internalA }, { legacySubject: 2, ...internalB }]
  };
  const verify = createOriginalAppSessionVerifier(config);
  assert.deepEqual(await verify(ownerA + "; unrelated=ignored"), internalA);
  assert.deepEqual(await verify(ownerB), internalB);
  assert.equal(await verify(ops), null);
  assert.equal(await verify("dep_node_session_1=" + randomBytes(32).toString("base64url")), null);
  assert.equal(await verify(ownerA + "; " + ownerB), null);
  assert.equal(await verify(ownerA.replace("=", " =")), null);
  assert.equal(await verify(undefined), null);
  assert.equal(await createOriginalAppSessionVerifier({
    ...config, pairs: [{ legacySubject: 1, ...internalA }]
  })(ownerB), null);
  assert.equal(await createOriginalAppSessionVerifier({
    ...config, pairs: [{ legacySubject: 1, accountId: internalA.accountId, spaceId: internalB.spaceId }]
  })(ownerA), null);

  const uploads = join(base, "uploads.sqlite");
  const uploadOrigin = new URL(origin).origin;
  const leaderApprovals = join(base, "leader-approvals.json");
  // This run has no authorized Vika recipient. Verify live Java access and that
  // no work is reserved without a leader binding.
  await writeFile(leaderApprovals, "[]", { mode: 0o600 });
  ownerDb = new DatabaseSync(ownerDbPath, { readOnly: true });
  let uploadBase;
  async function startUpload() {
    uploadDb = new DatabaseSync(uploads);
    const uploadStore = originalUploadStore(uploadDb);
    const leaderAttachments = createOriginalLeaderRoutes({
      owners: ownerDb, files: uploadDb, store: uploadStore, verifySession: verify, uploadOrigin,
      leaderApprovals, excludedPorts: [port], sessionToken: token
    });
    uploadServer = createOriginalUploadServer({ store: uploadStore, verifySession: verify, uploadOrigin, leaderAttachments });
    await once(uploadServer.listen(0, "127.0.0.1"), "listening");
    uploadBase = "http://127.0.0.1:" + uploadServer.address().port + "/api/attachments";
  }
  function upload(cookie, name, bytes, requestOrigin = uploadOrigin) {
    const form = new FormData();
    form.append("file", new File([bytes], name, { type: "application/octet-stream" }));
    const headers = { Origin: requestOrigin };
    if (cookie) headers.Cookie = cookie;
    return fetch(uploadBase, { ...options, method: "POST", body: form, headers, signal: AbortSignal.timeout(8000) });
  }
  function download(cookie, id) {
    return fetch(uploadBase + "/" + id, {
      ...options, headers: { Cookie: cookie }, signal: AbortSignal.timeout(8000)
    });
  }
  function leader(cookie, requestOrigin, attachmentId) {
    const headers = cookie ? { Cookie: cookie } : {};
    const method = attachmentId === undefined ? "GET" : "POST";
    if (method === "POST") {
      headers.Origin = requestOrigin;
      headers["Content-Type"] = "application/json";
    }
    return fetch(new URL("/api/chat/leader/attachments", uploadBase), {
      ...options, method, headers, signal: AbortSignal.timeout(8000),
      ...(method === "POST" && { body: JSON.stringify({ requestId: randomUUID(), attachmentId, text: "核对附件" }) })
    });
  }
  async function verifyBytes(cookie, saved, bytes) {
    const result = await download(cookie, saved.id);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Content-Type"), "application/octet-stream");
    assert.equal(result.headers.get("Cache-Control"), "no-store");
    assert.match(result.headers.get("Content-Disposition"), /^attachment; filename\*=UTF-8''/);
    assert.equal(decodeURIComponent(result.headers.get("Content-Disposition").split("''")[1]), saved.name);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  }
  await startUpload();
  const maxBytes = 5 * 1024 * 1024;
  const bytesA = Buffer.concat([Buffer.from([0, 255, 13, 10]), randomBytes(maxBytes - 4)]);
  const bytesB = randomBytes(1240);
  assert.equal((await upload(null, "无人登录.bin", bytesA)).status, 401);
  assert.equal((await upload(ownerA, "不信任来源.bin", bytesA, "http://127.0.0.1:1")).status, 403);
  assert.equal((await upload(ops, "运营不可上传.bin", bytesA)).status, 401);
  assert.equal((await upload(ownerA, "超限.bin", Buffer.alloc(maxBytes + 1))).status, 413);
  const responseA = await upload(ownerA, "账号甲-资料.bin", bytesA);
  assert.equal(responseA.status, 201);
  const savedA = await responseA.json();
  assert.equal(savedA.name, "账号甲-资料.bin");
  assert.equal(savedA.size, bytesA.length);
  const responseB = await upload(ownerB, "账号乙-资料.bin", bytesB);
  assert.equal(responseB.status, 201);
  const savedB = await responseB.json();
  assert.equal(savedB.name, "账号乙-资料.bin");
  assert.equal(savedB.size, bytesB.length);
  assert.notEqual(savedA.id, savedB.id);
  await verifyBytes(ownerA, savedA, bytesA);
  await verifyBytes(ownerB, savedB, bytesB);
  assert.equal((await download(ownerB, savedA.id)).status, 404);
  assert.equal((await download(ownerA, savedB.id)).status, 404);
  assert.equal(uploadDb.prepare("SELECT count(*) AS count FROM original_uploads").get().count, 2);

  assert.deepEqual(await (await leader(ownerA)).json(), { available: false });
  assert.deepEqual(await (await leader(ownerB)).json(), { available: false });
  assert.equal((await leader(null)).status, 401);
  assert.equal((await leader(ops)).status, 401);
  assert.deepEqual(await (await leader(ownerA, "http://127.0.0.1:1", savedA.id)).json(), { error: "origin-rejected" });
  assert.deepEqual(await (await leader(ownerA, uploadOrigin, savedA.id)).json(), { error: "leader-unavailable" });
  assert.equal(uploadDb.prepare("SELECT count(*) AS count FROM original_leader_deliveries").get().count, 0);
  console.log("Real Java login on the leader routes: unauthorized sessions and origin denied, no available leader or reserved delivery without approved Vika.");

  // Restart just the Node server/store; reuse the actual Java login session.
  await stopUpload();
  await startUpload();
  await verifyBytes(ownerA, savedA, bytesA);
  await verifyBytes(ownerB, savedB, bytesB);

  assert.equal((await fetch(origin + "/logout", { ...options, headers: { Cookie: ownerA } })).status, 302);
  assert.equal(await verify(ownerA), null);
  assert.equal((await leader(ownerA)).status, 401);
  assert.equal((await download(ownerA, savedA.id)).status, 401);
  assert.equal((await upload(ownerA, "已退出不能上传.bin", bytesA)).status, 401);
  assert.deepEqual(await verify(ownerB), internalB);
  await verifyBytes(ownerB, savedB, bytesB);
  const temporaryJava = new DatabaseSync(javaDb);
  try {
    const accountType = temporaryJava.prepare("UPDATE sys_user SET account_type = ? WHERE id = ?");
    accountType.run("OPS_ADMIN", 2);
    assert.equal(await verify(ownerB), null);
    accountType.run("OWNER", 2);
    assert.deepEqual(await verify(ownerB), internalB);
    temporaryJava.prepare("UPDATE sys_user SET status = ?, pwd_version = pwd_version + 1 WHERE id = ?").run("停用", 2);
  } finally {
    temporaryJava.close();
  }
  assert.equal(await verify(ownerB), null);
  assert.equal((await download(ownerB, savedB.id)).status, 401);
  assert.equal(uploadDb.prepare("SELECT count(*) AS count FROM original_uploads").get().count, 2);
  console.log("Real Java login → standalone Node upload: A/B multipart and byte-exact downloads, 5 MiB acceptance/overflow rejection, cross-account 404, unauthenticated/revoked 401, wrong origin 403, Node restart persistence passed.");
  console.log("Real Java→Node identity: two Java owners, separate private Node ownership, peer secret, no secondary login, ops/unpaired/duplicate rejected, logout and live revocation verified.");
} catch (error) {
  console.error(output);
  throw error;
} finally {
  await stopUpload();
  if (java && java.exitCode === null && java.signalCode === null) {
    java.kill("SIGTERM");
    const killer = setTimeout(() => java.kill("SIGKILL"), 5000);
    try { await stopped; } finally { clearTimeout(killer); }
  }
  ownerDb?.close();
  store?.close();
  await rm(base, { recursive: true, force: true });
}
