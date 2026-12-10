// Real Java servlet login + real Node upload/download. Only fresh loopback
// services and temporary databases are allowed; this tool takes no service URL.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { createOriginalSessionChatHandler } from "../node-platform/src/leader-chat/original-session-chat.mjs";
import { chatTurnStore } from "../node-platform/src/leader-chat/original-chat-api.mjs";
import { originalUploadStore } from "../node-platform/src/original-upload.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createOriginalAppSessionVerifier } from "../node-platform/src/original-app-session.mjs";
import { passwordRecord } from "../node-platform/src/auth.js";
import { openStore } from "../node-platform/src/store.js";

const chatBrowserMode = process.argv.length === 5 && process.argv[4] === "--chat-browser";
const chatAttachmentMode = process.argv.length === 5 && process.argv[4] === "--chat-attachments";
if (process.argv.length !== 4 && !chatBrowserMode && !chatAttachmentMode) {
  throw new Error("Usage: node tools/dep-original-session-integration.mjs TOMCAT_HOME WAR [--chat-browser|--chat-attachments]");
}
const [tomcat, war] = process.argv.slice(2, 4).map(path => resolve(path));
const contextPath = "/dep-ident-" + randomBytes(6).toString("hex");
const token = randomBytes(32).toString("base64url");
async function reservePort() {
  const lease = createServer();
  await once(lease.listen(0, "127.0.0.1"), "listening");
  const port = lease.address().port;
  await new Promise((resolve, reject) => lease.close(error => error ? reject(error) : resolve()));
  return port;
}

const port = await reservePort();
let attachmentPeerPort = 0;
if (chatAttachmentMode) {
  do { attachmentPeerPort = await reservePort(); } while (attachmentPeerPort === port);
}
const base = await mkdtemp(join(await realpath(tmpdir()), "dep-original-session-real-"));
const origin = "http://127.0.0.1:" + port + contextPath;
const endpoint = "/api/internal/original-app/session";
const uploadEntrypoint = fileURLToPath(new URL("../node-platform/src/start-original-upload.mjs", import.meta.url));
let java, store, uploadProcess, output = "";
const options = { redirect: "manual" };

function launch(command, args, options) {
  const child = spawn(command, args, options);
  const run = { child, error: null, closed: null };
  // Spawn failures still emit close. Track it without a rejecting error race
  // so both processes and the temporary SQLite files can always be cleaned up.
  child.on("error", error => { run.error ??= error; });
  run.closed = new Promise(resolve => child.once("close", (code, signal) => resolve([code, signal])));
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", chunk => { output = (output + String(chunk)).slice(-20000); });
  }
  return run;
}

function isRunning(run) {
  return !run.error && run.child.exitCode === null && run.child.signalCode === null;
}

async function stopProcess(run) {
  if (!run) return;
  const { child } = run;
  if (!child.pid || !isRunning(run)) return run.closed;
  child.kill("SIGTERM");
  const killer = setTimeout(() => child.kill("SIGKILL"), 5000);
  try { return await run.closed; } finally { clearTimeout(killer); }
}

async function waitReady(run, timeout, probe, label) {
  const until = Date.now() + timeout;
  while (Date.now() < until && isRunning(run)) {
    try {
      if (await probe() && isRunning(run)) return;
    } catch { /* The isolated process is still starting. */ }
    if (isRunning(run)) await delay(100);
  }
  throw new Error(label + " never became ready", { cause: run.error ?? undefined });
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
dep.vika.username=${chatBrowserMode || chatAttachmentMode ? "admin" : ""}
dep.leader.peer-port=${attachmentPeerPort}
`);
  await cp(war, join(base, "webapps", contextPath.slice(1) + ".war"));
  java = launch(join(tomcat, "bin", "catalina.sh"), ["run"], {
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
  await waitReady(java, 45_000, async () => {
    const response = await fetch(origin + "/login", { ...options, signal: AbortSignal.timeout(1500) });
    await response.arrayBuffer();
    return response.ok;
  }, "isolated Java app");

  if (chatBrowserMode) {
    const { verifyOriginalChat } = await import("./dep-original-chat-browser.mjs");
    await verifyOriginalChat(origin, javaDb);
  } else {
    await verifyOriginalUpload(javaDb);
  }
} catch (error) {
  console.error(output);
  throw error;
} finally {
  try {
    await stopProcess(uploadProcess);
  } finally {
    try {
      await stopProcess(java);
    } finally {
      try { store?.close(); }
      finally { await rm(base, { recursive: true, force: true }); }
    }
  }
}

async function verifyOriginalUpload(javaDb) {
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
  if (chatAttachmentMode) {
    assert.equal(await verify(ownerB), null, "The deployed one-leader scope denies the other Java account");
    await verifyChatAttachmentEntry(config, ownerA, ownerB, join(base,"uploads.sqlite"), new URL(origin).origin);
    return;
  }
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
  await chmod(ownerDbPath, 0o600);
  const uploadConfigPath = join(base, "upload.json");
  let uploadBase;
  async function startUpload() {
    let uploadPort;
    do { uploadPort = await reservePort(); } while (uploadPort === port);
    uploadBase = "http://127.0.0.1:" + uploadPort + "/api/attachments";
    await writeFile(uploadConfigPath, JSON.stringify({
      javaPort: port, contextPath, token, pairs: config.pairs, port: uploadPort,
      ownerDb: ownerDbPath, uploadDb: uploads, uploadOrigin
    }), { mode: 0o600 });
    uploadProcess = launch(process.execPath, [uploadEntrypoint, uploadConfigPath], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    await waitReady(uploadProcess, 8_000, async () => {
      const probe = await fetch(uploadBase + "/00000000-0000-0000-0000-000000000000", {
        ...options, signal: AbortSignal.timeout(1000)
      });
      const body = await probe.json();
      return probe.status === 401 && body.error === "sign-in-required";
    }, "standalone Node upload service");
  }
  function numberOfUploads() {
    const database = new DatabaseSync(uploads, { readOnly: true });
    try { return database.prepare("SELECT count(*) AS count FROM original_uploads").get().count; }
    finally { database.close(); }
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
  assert.equal(numberOfUploads(), 2);

  // Restart just the Node server/store; reuse the actual Java login session.
  assert.deepEqual(await stopProcess(uploadProcess), [0, null], "Node process should stop cleanly");
  await startUpload();
  await verifyBytes(ownerA, savedA, bytesA);
  await verifyBytes(ownerB, savedB, bytesB);

  assert.equal((await fetch(origin + "/logout", { ...options, headers: { Cookie: ownerA } })).status, 302);
  assert.equal(await verify(ownerA), null);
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
  assert.equal(numberOfUploads(), 2);
  console.log("Real Java login → standalone Node entrypoint (isolated): A/B multipart and byte-exact downloads, 5 MiB acceptance/overflow rejection, cross-account 404, unauthenticated/revoked 401, wrong origin 403, Node restart persistence passed.");
  console.log("Real Java→Node identity: two Java owners, separate private Node ownership, peer secret, no secondary login, ops/unpaired/duplicate rejected, logout and live revocation verified.");
}

async function verifyChatAttachmentEntry(session, ownerA, ownerB, uploadDb, uploadOrigin) {
  const chat = new DatabaseSync(":memory:");
  const route = origin + "/api/chat/attachments";
  const maximum = 5 * 1024 * 1024;
  let listener, files, saved;
  const store = chatTurnStore(chat);
  const split = cookie => cookie ? { Cookie:cookie } : {};
  const auth = cookie => ({ ...options, headers:split(cookie), signal:AbortSignal.timeout(10000) });
  const post = (name, bytes, cookie=ownerA, source=uploadOrigin) => {
    const form = new FormData();
    form.append("file", new File([bytes],name));
    return fetch(route, { ...options, method:"POST", headers:{ ...split(cookie), Origin:source },
      signal:AbortSignal.timeout(10000), body:form });
  };
  async function start() {
    files = new DatabaseSync(uploadDb);
    listener = createHttpServer(createOriginalSessionChatHandler({
      session, tomcatRelay:true, instance:"dep", routePath:"/api/chat/leader",
      expectedOrigin:uploadOrigin, stateDir:base, nativeDb:join(base,"unused-native.sqlite"),
      store, uploadStore:originalUploadStore(files),
    }));
    await once(listener.listen(attachmentPeerPort,"127.0.0.1"),"listening");
  }
  async function stop() {
    if (listener?.listening) {
      listener.closeAllConnections();
      await new Promise(resolve=>listener.close(resolve));
    }
    files?.close();
    files = null;
  }
  try {
    await start();
    const page = await fetch(origin + "/chat",auth(ownerA));
    assert.equal(page.status,200);
    const html = await page.text();
    assert.match(html,/id="chatAttachmentPick"/);
    assert.match(html,/id="chatAttachmentInput" type="file" aria-label="上传附件"/);
    assert.doesNotMatch(html,/attachmentInput\.click\(\)/);
    const js = html.match(/<script>(?=[^]*const attachmentPath)([^]*?)<\/script>/g)?.at(-1) ?? "";
    assert.ok(html.includes('"/api/chat/attachments"')&&js.includes("FormData"));
    assert.equal((await post("bad-origin.bin",Buffer.from([10]),ownerA,"http://127.0.0.1:1")).status,403);
    assert.equal((await post("oversize.bin",Buffer.alloc(maximum+1))).status,413);
    assert.notEqual((await post("anonymous.bin",Buffer.from([10]),null)).status,201);
    const bytes = randomBytes(maximum);
    const upload = await post("验收附件.bin",bytes);
    assert.equal(upload.status,201,await upload.clone().text());
    saved = await upload.json();
    assert.equal(saved.size,maximum);
    const listed = await fetch(route,auth(ownerA));
    assert.equal(listed.status,200);
    assert.deepEqual((await listed.json()).files,[saved]);
    const download = async cookie => fetch(route+"/"+saved.id,auth(cookie));
    async function verifyDownload(){
      const response = await download(ownerA);
      assert.equal(response.status,200);
      assert.equal(response.headers.get("Content-Type").split(";", 1)[0],"application/octet-stream");
      assert.equal(response.headers.get("X-Content-Type-Options"),"nosniff");
      assert.match(response.headers.get("Content-Disposition"),/^attachment; filename\*=UTF-8''/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    }
    await verifyDownload();
    assert.notEqual((await download(ownerB)).status,200);
    const direct = "http://127.0.0.1:"+attachmentPeerPort+"/api/attachments";
    assert.equal((await fetch(direct,auth(ownerA))).status,404,"Node requires the private relay");
    const testOwnerB = { Authorization:"Bearer "+session.token, Cookie:ownerB };
    assert.equal((await fetch(direct+"/"+saved.id,{headers:testOwnerB})).status,401,"a different original Java account is not enrolled in this leader");
    const privateList = await fetch(direct,{headers:testOwnerB});
    assert.equal(privateList.status,401);
    assert.ok(!Object.hasOwn(await privateList.json(),"files"));
    const chatResponse = await fetch(origin+"/api/chat/leader",auth(ownerA));
    assert.equal(chatResponse.status,200);
    assert.equal(chat.prepare("select count(*) as n from original_chat_turns").get().n,0,"upload must not dispatch or send anything");
    await stop(); await start(); await verifyDownload();
    await verifyExplicitLeaderAttachment();
    assert.equal((await fetch(origin+"/logout",auth(ownerA))).status,302);
    assert.notEqual((await download(ownerA)).status,200);
    console.log("Real Java sign-in and original JSP → same-origin multipart relay: 5 MiB, private listing, byte-exact download, restart persistence, missing private relay, cross-account, logout and no task/message passed.");
  } finally {
    await stop();
    chat.close();
  }


  async function verifyExplicitLeaderAttachment() {
    const nonce = randomBytes(24).toString("hex");
    const content = Buffer.from("原文标记：" + nonce + "\n");
    const save = async (name,data)=>{
      const r = await post(name,data);
      assert.equal(r.status,201);
      return r.json();
    };
    const file = await save("专用实测.txt",content);
    const second = await save("另一文件.txt",Buffer.alloc(4096,65));
    const invalid = await save("坏编码.txt",Buffer.from([0xff]));
    const oversized = await save("不可随附.txt",Buffer.alloc(4097,66));
    const message = {text:"请读取我随本条消息发送的附件，并引用其中的原文标记。",requestId:"verify-file-turn",attachmentId:file.id};
    const send = (body=message,cookie=ownerA) => fetch(origin + "/api/chat/leader",{
      ...options, method:"POST",signal:AbortSignal.timeout(5000),
      headers:{...split(cookie),Origin:uploadOrigin,"Content-Type":"application/json"},body:JSON.stringify(body)
    });
    assert.equal(chat.prepare("select count(*) as n from original_chat_turns").get().n,0);
    assert.notEqual((await send(message,ownerB)).status,200,"another Java login cannot post a file to this leader");
    for(const id of [saved.id,invalid.id,oversized.id]){
      assert.equal((await send({...message,attachmentId:id})).status,422);
    }
    assert.equal((await send({...message,attachmentId:randomBytes(4).toString("hex")+"-f123-4567-89ab-123456789abc"})).status,404);
    const first = await send();
    assert.equal(first.status,200,await first.clone().text());
    assert.equal((await send()).status,200);
    assert.equal((await send({...message,attachmentId:second.id})).status,409);
    assert.equal((await send({text:message.text,requestId:message.requestId})).status,409);
    assert.equal(chat.prepare("select count(*) as n from original_chat_turns").get().n,1);
    assert.equal(chat.prepare("select count(*) as n from original_chat_attachments").get().n,1);
    const pending = await readdir(join(base,"queue"));
    assert.equal(pending.length,1);
    const raw = await readFile(join(base,"queue",pending[0]),"utf8");
    const event = JSON.parse(raw);
    assert.equal(event.kind,"message.created");
    assert.equal(event.content.text,message.text);
    assert.ok(!raw.includes(nonce) && !raw.includes(content.toString("base64")) && !raw.includes(file.id));
    const [ref] = event.content.attachments;
    assert.match(ref.id,/^file_[0-9a-f-]{36}$/);
    assert.equal(ref.name,file.name);
    const connector = fileURLToPath(new URL("./dep-connector-poc/connector.mjs",import.meta.url));
    const child = spawn(process.execPath,[connector],{env:{DEP_STATE_DIR:base,DEP_CONNECTOR_NAME:"dep"},stdio:["pipe","pipe","ignore"]});
    const exit = once(child,"exit");
    const timeout = setTimeout(() => child.kill(),8000);
    try {
      const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
      const wait=async match=>{
        for(;;){
          const {value,done}=await lines.next();
          assert.equal(done,false,"connector stopped before sending expected frame");
          const frame=JSON.parse(value);
          if(match(frame))return frame;
        }
      };
      const cmd=(id,operation,payload)=>child.stdin.write(JSON.stringify({id,type:"REQUEST",operation,payload})+"\n");
      cmd("start","start");
      assert.deepEqual(await wait(frame=>frame.type==="EVENT"),event);
      const ask=async (id,input)=>{
        cmd(id,"action",{name:"message.media",input});
        return wait(frame=>frame.request_id===id);
      };
      assert.equal((await ask("no-key",{message_id:event.message.id})).ok,false);
      assert.equal((await ask("wrong-key",{message_id:event.message.id,key:"file_"+second.id})).ok,false);
      assert.equal((await ask("wrong-msg",{message_id:"dep-chat-msg-"+"a".repeat(43),key:ref.id})).ok,false);
      const exact=await ask("read-file",{message_id:event.message.id,key:ref.id});
      assert.equal(exact.ok,true);
      const media=exact.result.media[0];
      assert.equal(media.name,file.name);
      assert.equal(media.mime_type,"text/plain");
      assert.deepEqual(await readFile(media.path),content);
      assert.equal((await send()).status,200,"retry stays idempotent after connector hand-off");
      assert.equal((await readdir(join(base,"queue"))).length,0);

      // Restart the Java-facing Node relay, then attach the original upload to a new message.
      await stop(); await start();
      const again = await send({...message,requestId:"verify-file-second-turn"});
      assert.equal(again.status,200,await again.clone().text());
      const secondEvent = await wait(frame=>frame.type==="EVENT");
      const [secondRef] = secondEvent.content.attachments;
      assert.notEqual(secondEvent.message.id,event.message.id);
      assert.notEqual(secondRef.id,ref.id);
      assert.equal(secondRef.storage_key,ref.storage_key);
      assert.equal((await ask("old-key-new-message",{message_id:secondEvent.message.id,key:ref.id})).ok,false);
      const secondRead = await ask("read-shared-file",{message_id:secondEvent.message.id,key:secondRef.id});
      assert.equal(secondRead.ok,true);
      assert.equal(secondRead.result.media[0].path,media.path);
      assert.deepEqual(await readFile(media.path),content);
      assert.deepEqual(await readdir(join(base,"attachments")),[ref.storage_key+".txt"]);
      const original = await fetch(route+"/"+file.id,auth(ownerA));
      assert.equal(original.status,200);
      assert.deepEqual(Buffer.from(await original.arrayBuffer()),content);
      cmd("stop","stop");
    } finally {
      clearTimeout(timeout);
      if(child.exitCode===null&&child.signalCode===null)child.kill();
      await exit;
    }
    const chatAfter = await fetch(origin+"/api/chat/leader",auth(ownerA));
    assert.equal(chatAfter.status,200);
    const last=(await chatAfter.json()).data.at(-1);
    assert.equal(last.attachmentName,file.name);
    assert.equal(last.assistantMarkdown,null,"connector response is not a model reply");
    console.log("Java chat → actual connector media: byte-exact read, relay restart and single private copy for multiple messages passed; no model was run.");
  }
}
