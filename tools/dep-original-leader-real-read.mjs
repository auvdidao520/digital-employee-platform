// #194 backend acceptance using the #196 Java session/upload and #193 integrated leader ingress.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { passwordRecord } from "../node-platform/src/auth.js";
import { createOriginalLeaderRoutes } from "../node-platform/src/original-leader-routes.mjs";
import { createOriginalAppSessionVerifier } from "../node-platform/src/original-app-session.mjs";
import { createOriginalUploadServer, originalUploadStore } from "../node-platform/src/original-upload.mjs";
import { readPrivateJsonFile } from "../node-platform/src/private-json.js";
import { openStore } from "../node-platform/src/store.js";
import { requestVikaBridgeJson, validateVikaBridgeConfig } from "../node-platform/src/vika-bridge-http.js";
import { validDispatchAttemptKey } from "../node-platform/src/vika-identifiers.js";
import { readVikaRoundResult } from "../node-platform/src/vika-work-order.js";
import { codexAttachmentReadCommand, codexAttachmentTrace, hasPinnedCodexSelection } from "./dep-codex-attachment-audit.mjs";

const host = "127.0.0.1";
const usage = "Usage: node tools/dep-original-leader-real-read.mjs TOMCAT_HOME WAR [PRIVATE_ISOLATED_VIKA_APPROVAL_JSON]";
const attachmentRoute = "/api/attachments";
const leaderRoute = "/api/chat/leader/attachments";
const pending = new Set(["not-observed", "in-progress", "awaiting-report"]);

class CheckFailure extends Error {}
class Blocked extends Error {}

function check(condition, message) {
  if (!condition) throw new CheckFailure(message);
}

function report(stage, details = {}) {
  console.log(JSON.stringify({ stage, ...details }));
}

function readApproval(filename) {
  try {
    const approval = readPrivateJsonFile(resolve(filename), 4096);
    const { scope, approvalRef, model, port, token, expectedBinding, nativeDb, runtime = "pi" } = approval;
    const safeLabel = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
    const fields = new Set(["scope", "approvalRef", "model", "port", "token", "expectedBinding", "nativeDb", "runtime"]);
    if (Object.keys(approval).some(key => !fields.has(key)) ||
        !["pi", "codex"].includes(runtime) || (runtime === "codex" && model !== "gpt-6.2-sol") || scope !== "dep194-isolated-real-leader" ||
        !safeLabel(approvalRef) || !safeLabel(model) || typeof nativeDb !== "string" ||
        !isAbsolute(nativeDb) || basename(nativeDb) !== "superagent.sqlite3") throw new Error();
    const bridge = { port, token, expectedBinding };
    validateVikaBridgeConfig(bridge);
    return { approvalRef, model, runtime, bridge, nativeDb: resolve(nativeDb) };
  } catch {
    throw new Blocked("需要有效的隔离领导和真实模型授权文件");
  }
}

function request(origin, path, options = {}) {
  return fetch(origin + path, { redirect: "error", signal: AbortSignal.timeout(10_000), ...options });
}

async function listen(server, port = 0) {
  await once(server.listen(port, host), "listening");
  return server.address().port;
}

async function close(server) {
  if (!server?.listening) return;
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
}

async function prepareTomcat(tomcat, war, base, port, contextPath) {
  for (const name of ["conf", "logs", "temp", "webapps", "work", "home"]) await mkdir(join(base, name));
  for (const name of ["catalina.properties", "context.xml", "web.xml", "logging.properties"]) {
    await cp(join(tomcat, "conf", name), join(base, "conf", name));
  }
  await writeFile(join(base, "conf", "server.xml"), `<?xml version="1.0" encoding="utf-8"?>
<Server port="-1">
 <Service name="Catalina">
  <Connector address="${host}" port="${port}" protocol="HTTP/1.1"/>
  <Engine name="Catalina" defaultHost="localhost">
   <Host name="localhost" appBase="webapps" unpackWARs="true" autoDeploy="false" deployOnStartup="true"/>
  </Engine>
 </Service>
</Server>`);
  await writeFile(join(base, "conf", "dep-vika.properties"), `jdbc.url=jdbc:sqlite:${join(base, "java.sqlite")}
vika.enabled=false
dep.vika.bridge-url=
dep.vika.bridge-token=
dep.vika.username=
`);
  await cp(war, join(base, "webapps", contextPath.slice(1) + ".war"));
}

async function awaitJava(origin, exited) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (exited()) break;
    try {
      const response = await request(origin, "/login", { signal: AbortSignal.timeout(1500) });
      await response.arrayBuffer();
      if (response.ok) return;
    } catch { /* The newly started Tomcat may not be listening yet. */ }
    await delay(250);
  }
  throw new CheckFailure("隔离 Tomcat 未在 45 秒内启动原版登录");
}

async function originalLogin(origin, username) {
  const response = await request(origin, "/login", {
    redirect: "manual", method: "POST", body: new URLSearchParams({ username, password: "123456" })
  });
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("JSESSIONID="))?.split(";")[0];
  check(response.status === 302 && /^JSESSIONID=[A-Za-z0-9_.-]+$/.test(cookie ?? ""),
    "原版 Java 登录未签发会话");
  return cookie;
}

async function uploadProbe(origin, uploadOrigin, cookie, bytes) {
  const form = new FormData();
  form.append("file", new File([bytes], "dep194-proof.txt", { type: "text/plain" }));
  const response = await request(origin, attachmentRoute, {
    method: "POST", headers: { Cookie: cookie, Origin: uploadOrigin }, body: form
  });
  check(response.status === 201, "独立附件 API 上传失败，HTTP " + response.status);
  const saved = await response.json();
  check(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(saved.id) &&
    saved.name === "dep194-proof.txt" && saved.size === bytes.length, "上传返回的附件元数据不匹配");
  return saved.id;
}

async function awaitNativeResult(bridge, key) {
  const deadline = Date.now() + 180_000;
  let state = "not-observed";
  while (Date.now() < deadline) {
    const result = await readVikaRoundResult(bridge, key, { timeoutMs: 2500 });
    state = result.state;
    if (state === "result") return result;
    if (!pending.has(state)) throw new CheckFailure("Vika 原轮报告探测结束，状态 " + state);
    await delay(1500);
  }
  throw new CheckFailure("等待 Vika 原轮报告超时，最后状态 " + state);
}

// This is the daemon's native audit schema at 7143a7ea.
// The bridge verifies the selected round, and the audit separately proves who read it.
async function openNativeAudit(path, expectedBinding) {
  let db;
  try {
    const directory = dirname(path);
    const marker = join(directory, ".dep-binding-id");
    if (await realpath(path) !== path || !(await lstat(path)).isFile() ||
        ((await lstat(directory)).mode & 0o077) ||
        !(await lstat(marker)).isFile() || (await lstat(marker)).size > 128 ||
        (await readFile(marker, "utf8")).trim() !== expectedBinding) throw new Error();
    db = new DatabaseSync(path, { readOnly: true });
    return {
      db,
      inbound: db.prepare(`
        SELECT seq, message_id AS messageId, event_json AS envelope
        FROM connector_events
        WHERE connector_instance = 'dep' AND event_id = ?
          AND subject_type = 'platform_task' AND subject_id = ?
      `),
      activities: db.prepare(`
        SELECT id, event_key AS eventKey, kind, status, summary, turn_id AS turnId, detail_json AS detail
        FROM activities WHERE inbound_seq = ? AND kind IN (
          'agent.turn_started', 'agent.tool_called', 'agent.tool_completed', 'agent.tool',
          'agent.note', 'agent.turn_completed'
        ) ORDER BY id LIMIT 1001
      `)
    };
  } catch {
    db?.close();
    throw new Blocked("缺少与获准绑定匹配的私有 Vika 原生审计库，未执行投递");
  }
}

function recordedInput(row) {
  try { return JSON.parse(row.detail.input); }
  catch { return null; }
}

function readTrace(audit, key, marker, { runtime, model, nativeDb, expectedText }) {
  const eventId = "dep-task-" + key + "-a1";
  const inbound = audit.inbound.get(eventId, key);
  if (!inbound || inbound.messageId !== key + ":a1") return null;
  check(!inbound.envelope.includes(marker), "随机标记泄漏到原生事件的可见字段");
  const rows = audit.activities.all(inbound.seq);
  if (rows.length > 1000) return null;
  if (runtime === "codex") {
    const path = join(dirname(nativeDb), "dep-state", "attachments", key + ".txt");
    const trace = codexAttachmentTrace(rows.map(row => ({ ...row, detail: JSON.parse(row.detail) })),
      { inbound, path, expectedText, marker, model });
    return trace ? { eventId, ...trace } : null;
  }
  const pi = rows.flatMap(row => {
    const session = /^pi:(.+):agent\.[a-z_]+:\d+$/.exec(row.eventKey)?.[1];
    const detail = JSON.parse(row.detail);
    return session && detail.runtime === "pi" ? [{ ...row, session, detail }] : [];
  });
  const onlyThisInput = row =>
    Array.isArray(row.detail.inboundSeqs) && row.detail.inboundSeqs.length === 1 &&
    row.detail.inboundSeqs[0] === inbound.seq;
  for (const end of pi.filter(row => row.kind === "agent.turn_completed" &&
      row.status === "completed" && onlyThisInput(row) && row.detail.outputTokens > 0)) {
    const turn = pi.filter(row => row.session === end.session && row.id < end.id);
    const start = turn.findLast(row => row.kind === "agent.turn_started");
    if (!start || !onlyThisInput(start)) continue;
    const calls = turn.filter(row => row.id > start.id && row.kind === "agent.tool_called" && row.detail.toolId);
    const succeeded = call => turn.find(row => row.id > call.id &&
      row.kind === "agent.tool_completed" && row.status === "COMPLETED" &&
      row.detail.toolId === call.detail.toolId && row.detail.toolName === call.detail.toolName);
    for (const media of calls.filter(call => /^(?:mcp__personal_agent__)?get_message_media$/.test(call.detail.toolName) &&
        recordedInput(call)?.message_id === inbound.messageId)) {
      const mediaDone = succeeded(media);
      if (!mediaDone) continue;
      for (const read of calls.filter(call => call.id > mediaDone.id && call.detail.toolName === "read")) {
        const path = recordedInput(read)?.path;
        if (typeof path !== "string" || !isAbsolute(path) ||
            !path.endsWith("/dep-state/attachments/" + key + ".txt") ||
            !mediaDone.detail.output?.split("\n").some(line => line.endsWith(": " + path))) continue;
        const readDone = succeeded(read);
        if (!readDone?.detail.output?.split("\n").includes(marker)) continue;
        const quote = turn.find(row => row.id > readDone.id && row.kind === "agent.note" && row.summary.includes(marker));
        if (quote) return {
          eventId, inboundSeq: inbound.seq, mediaCallActivityId: media.id, mediaResultActivityId: mediaDone.id,
          readCallActivityId: read.id, readResultActivityId: readDone.id, leaderQuoteActivityId: quote.id,
          leaderTurnActivityId: end.id
        };
      }
    }
  }
  return null;
}

async function awaitLeaderRead(audit, key, marker, evidence) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const trace = readTrace(audit, key, marker, evidence);
    if (trace) return trace;
    await delay(1000);
  }
  throw new Blocked("原轮报告包含标记，但缺少同一事件的领导工具读文件及模型复述证据");
}

async function run(tomcat, war, approval) {
  const base = await mkdtemp(join(tmpdir(), "dep194-leader-read-"));
  let stage = "java-start";
  let java, javaDone, javaExited = false, owners, files, uploadServer, nativeAudit, leaderOwners;
  try {
    const lease = createServer();
    const javaPort = await listen(lease);
    await close(lease);
    const javaOrigin = "http://" + host + ":" + javaPort;
    const contextPath = "/dep194-" + randomBytes(6).toString("hex");
    const javaApp = javaOrigin + contextPath;
    const peerToken = randomBytes(32).toString("base64url");
    await prepareTomcat(tomcat, war, base, javaPort, contextPath);
    java = spawn(join(tomcat, "bin", "catalina.sh"), ["run"], {
      cwd: base,
      env: {
        PATH: process.env.PATH,
        ...(process.env.JAVA_HOME && { JAVA_HOME: process.env.JAVA_HOME }),
        HOME: join(base, "home"), CATALINA_HOME: tomcat, CATALINA_BASE: base,
        DEP_ORIGINAL_SESSION_PEER_TOKEN: peerToken
      },
      stdio: "ignore"
    });
    javaDone = new Promise(resolve => {
      const done = () => { javaExited = true; resolve(); };
      java.once("exit", done);
      java.once("error", done);
    });
    await awaitJava(javaApp, () => javaExited);

    stage = "java-login";
    const [cookieA, cookieB] = await Promise.all([originalLogin(javaApp, "admin"), originalLogin(javaApp, "viewer")]);
    const ownerDb = join(base, "owners.sqlite");
    owners = openStore(ownerDb);
    for (const name of ["dep194.owner-b", "dep194.owner-a"]) {
      const unused = await passwordRecord(randomBytes(32).toString("base64url"));
      check(owners.createAccount(name, name, unused), "无法创建临时 Node 归属记录");
    }
    const ownerA = owners.ownerPrincipalForAccount(2);
    const ownerB = owners.ownerPrincipalForAccount(1);
    check(ownerA && ownerB && ownerA.spaceId !== ownerB.spaceId && cookieA !== cookieB, "账号隔离初始化失败");
    const pairs = [{ legacySubject: 1, ...ownerA }, { legacySubject: 2, ...ownerB }];
    const verifySession = createOriginalAppSessionVerifier({
      javaPort, contextPath, token: peerToken, pairs, readCurrentOwner: owners.ownerPrincipalForAccount
    });
    const [verifiedA, verifiedB] = await Promise.all([verifySession(cookieA), verifySession(cookieB)]);
    check(verifiedA?.accountId === ownerA.accountId && verifiedB?.accountId === ownerB.accountId,
      "Java 会话未映射到各自的临时 Node 归属");
    report("java-login", { owners: 2 });

    stage = "private-upload";
    files = new DatabaseSync(join(base, "uploads.sqlite"));
    const uploads = originalUploadStore(files);
    uploadServer = createOriginalUploadServer({ store: uploads, verifySession, uploadOrigin: javaOrigin });
    const uploadPort = await listen(uploadServer);
    const uploadOrigin = "http://" + host + ":" + uploadPort;
    const marker = "DEP194_" + randomBytes(24).toString("hex");
    const bytes = Buffer.from("隔离验收随机标记\n" + marker + "\n");
    const attachmentId = await uploadProbe(uploadOrigin, javaOrigin, cookieA, bytes);
    const download = cookie => request(uploadOrigin, attachmentRoute + "/" + attachmentId, { headers: { Cookie: cookie } });
    const own = await download(cookieA);
    check(own.status === 200 && Buffer.from(await own.arrayBuffer()).equals(bytes), "原文件下载字节不一致");
    const foreign = await download(cookieB);
    check(foreign.status === 404, "另一个 Java 账号未得到附件 404");
    await foreign.arrayBuffer();
    report("private-upload", { attachmentId, byteExact: true, otherOwnerStatus: 404 });

    stage = "model-authorization";
    if (!approval) throw new Blocked("本次未提供已获准的隔离原数字领导及真实模型配置，未执行投递和模型验证");
    const { approvalRef, model, runtime, bridge, nativeDb } = approval;
    if (runtime === "codex" && !codexAttachmentReadCommand(join(dirname(nativeDb), "dep-state", "probe.txt"))) {
      throw new Blocked("Codex 实读验收需要不含空格或特殊字符的隔离 Linux 路径，未执行投递");
    }
    check(![javaPort, uploadPort].includes(bridge.port) && bridge.token !== peerToken,
      "隔离 Vika 桥接与本次 Java/上传服务配置冲突");
    const health = await requestVikaBridgeJson(bridge, "/health", { timeoutMs: 2500, maxBytes: 1024 });
    if (health.status !== 200 || health.value?.ready !== true || health.value.binding !== bridge.expectedBinding) {
      throw new Blocked("获准的隔离 Vika 桥接未就绪、无权限或运行绑定不匹配，未执行投递");
    }
    nativeAudit = await openNativeAudit(nativeDb, bridge.expectedBinding);
    report("model-authorization", { approvalRef, model, runtime });

    stage = "leader-ingress";
    const bindingKey = "dep194-isolated-leader";
    check(owners.registerMember("dep194.owner-a", "leader", "DEP #194 隔离数字领导", bindingKey),
      "无法绑定本账号的隔离领导");
    const current = owners.leaderBindingForSpace(ownerA.spaceId);
    check(current?.bindingKey === bindingKey, "本账号的领导绑定不匹配");
    const { memberId, generation } = current;
    const leaderApprovals = join(base, "leader-approvals.json");
    await writeFile(leaderApprovals, JSON.stringify([{ ...bridge, spaceId: ownerA.spaceId, memberId, generation, bindingKey }]),
      { mode: 0o600, flag: "wx" });
    leaderOwners = new DatabaseSync(ownerDb, { readOnly: true });
    const leaderAttachments = createOriginalLeaderRoutes({
      owners: leaderOwners, files, store: uploads, verifySession, uploadOrigin: javaOrigin,
      leaderApprovals, excludedPorts: [javaPort, uploadPort], sessionToken: peerToken
    });
    await close(uploadServer);
    uploadServer = createOriginalUploadServer({ store: uploads, verifySession, uploadOrigin: javaOrigin, leaderAttachments });
    await listen(uploadServer, uploadPort);
    for (const [cookie, expected] of [[cookieA, true], [cookieB, false]]) {
      const access = await request(uploadOrigin, leaderRoute, { headers: { Cookie: cookie } });
      check(access.status === 200 && (await access.json()).available === expected,
        "候选 #193 接口不可用或领导账号隔离未生效");
    }

    stage = "leader-queue";
    const requestId = randomUUID();
    const readInstruction = runtime === "codex"
      ? "仅运行一条 cat -- 绝对路径 命令，将绝对路径换成工具返回的安全路径，不加重定向、管道或其他命令"
      : "使用 read 打开文件";
    const text = "请由数字领导本人使用 get_message_media 取得本工单附件，再" + readInstruction +
      "。在本轮领导模型的正文输出中原样复述文件内独占一行的验收标记，并确保最终原生工单报告的成果正文也包含这一行。只读附件，照常完成工单。";
    const body = JSON.stringify({ text, requestId, attachmentId });
    const submit = async () => {
      const response = await request(uploadOrigin, leaderRoute, {
        method: "POST", headers: { Cookie: cookieA, Origin: javaOrigin, "Content-Type": "application/json" }, body
      });
      check(response.status === 202 && (await response.json()).state === "queued",
        "未收到明确入队响应，HTTP " + response.status);
    };
    if (runtime === "codex" && !hasPinnedCodexSelection(nativeAudit.db, model)) {
      throw new Blocked("隔离 Codex 的活跃运行时、模型或推理强度不匹配，未执行投递");
    }
    await submit();
    const ledgerRows = files.prepare(`
      SELECT attempt_key AS key, queued FROM original_leader_deliveries
      WHERE space_id = ? AND account_id = ? AND request_id = ?
    `);
    const readAttempt = () => ledgerRows.all(ownerA.spaceId, ownerA.accountId, requestId);
    const [attempt, ...extra] = readAttempt();
    check(!extra.length && attempt?.queued === 1 && validDispatchAttemptKey(attempt.key),
      "入队响应无法关联到唯一的本账号投递账本记录");
    report("queued", { requestId, attachmentId, attemptKey: attempt.key });
    await submit();
    const repeated = readAttempt();
    check(repeated.length === 1 && repeated[0].queued === 1 && repeated[0].key === attempt.key,
      "同一 requestId 重试产生不同的投递记录");

    stage = "native-model-result";
    const result = await awaitNativeResult(bridge, attempt.key);
    check(result.round === 1, "报告不属于这次投递的原始轮次");
    const matched = result.draft.match(/DEP194_[a-f0-9]{48}(?![a-f0-9])/g)?.find(value => value === marker);
    check(matched, "Vika 原生报告成果正文未包含文件正文中的随机标记");
    stage = "owner-report";
    const reportPath = leaderRoute + "/" + requestId;
    const ownReport = await request(uploadOrigin, reportPath, { headers: { Cookie: cookieA } });
    check(ownReport.status === 200, "原版账号的报告接口不可用，HTTP " + ownReport.status);
    const visible = await ownReport.json();
    check(visible.state === "report" && visible.draft === result.draft && visible.summary === result.summary,
      "原版账号取得的报告与 Vika 原轮报告不一致");
    const foreignReport = await request(uploadOrigin, reportPath, { headers: { Cookie: cookieB } });
    check(foreignReport.status === 403, "另一个 Java 账号未被阻止读取领导报告");
    await foreignReport.arrayBuffer();

    stage = "native-leader-read";
    const trace = await awaitLeaderRead(nativeAudit, attempt.key, matched, { runtime, model, nativeDb, expectedText: bytes.toString("utf8") });
    report("leader-read-passed", {
      approvalRef, model, runtime, requestId, attachmentId, attemptKey: attempt.key,
      taskId: result.taskId, round: result.round, reportId: result.reportId,
      ...trace, markerSha256: createHash("sha256").update(matched).digest("hex")
    });
  } catch (error) {
    if (error instanceof Blocked) {
      report("blocked", { at: stage, reason: error.message });
      return 2;
    }
    report("failed", { at: stage, reason: error instanceof CheckFailure ? error.message : "运行失败，请核对该阶段的隔离依赖" });
    return 1;
  } finally {
    await close(uploadServer);
    if (java && !javaExited) {
      java.kill("SIGTERM");
      const killer = setTimeout(() => java.kill("SIGKILL"), 5000);
      try { await javaDone; } finally { clearTimeout(killer); }
    }
    nativeAudit?.db.close();
    leaderOwners?.close();
    files?.close();
    owners?.close();
    await rm(base, { recursive: true, force: true });
  }
  return 0;
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--help") {
  console.log(usage);
} else if (args.length < 2 || args.length > 3 || args.some(arg => !arg || arg.startsWith("-"))) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    const [tomcat, war, approvalFile] = args;
    const approval = approvalFile ? readApproval(approvalFile) : null;
    process.exitCode = await run(resolve(tomcat), resolve(war), approval);
  } catch (error) {
    report(error instanceof Blocked ? "blocked" : "failed", {
      at: "setup-or-cleanup", reason: error instanceof Blocked ? error.message : "临时环境初始化或清理失败"
    });
    process.exitCode = error instanceof Blocked ? 2 : 1;
  }
}
