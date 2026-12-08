import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const upstream = resolve(process.argv[2]);
const project = resolve(process.argv[3] ?? ".");
const bridgeDir = join(project, "tools/dep-connector-poc");
const cli = join(project, "node-platform/src/main.js");
const { readVikaRoundResult } = await import(pathToFileURL(join(project, "node-platform/src/vika-work-order.js")));
const root = await mkdtemp(join(tmpdir(), "dep-vika-"));
const platformDb = join(root, "platform.sqlite");
const stop = async child => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 4000);
  try { await exited; } finally { clearTimeout(force); }
};
const children = [];
const start = (entry, env) => {
  const child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  return child;
};
const reservePort = async () => {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((ok, fail) => listener.close(e => e ? fail(e) : ok()));
  return port;
};
const get = (port, token) => fetch("http://127.0.0.1:" + port + "/health", {
  signal: AbortSignal.timeout(800), headers: token ? { authorization: "Bearer " + token } : {},
});
async function awaitHealth(port, child, predicate, token) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error("Process exited before ready");
    try {
      const response = await get(port, token);
      if (response.ok) {
        const result = await response.json();
        if (predicate(result)) return result;
      }
    } catch {}
    await delay(250);
  }
  throw Error("Timed out waiting for health");
}
async function instance(id) {
  const home = join(root, id);
  const dataDir = join(home, "data");
  const workspace = join(home, "work");
  const ovConfig = join(home, "ovcli.conf");
  const manifest = join(home, "config.json");
  const modelHandshake = join(home, "codex-handshake.mjs");
  await mkdir(dataDir, { recursive: true });
  await mkdir(workspace);
  await writeFile(ovConfig, JSON.stringify({ url: "http://127.0.0.1:1" }));
  // Exercise real daemon tools with deterministic model turns, no model API.
  const fixtureTrace = join(home, "fixture-trace.ndjson");
  const actionClient = pathToFileURL(join(upstream, "packages/daemon/src/actions/client.mjs")).href;
  await writeFile(modelHandshake, "#!" + process.execPath + "\n" + String.raw`
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
import { actionEndpoint, callTool } from ${JSON.stringify(actionClient)};
const emit = value => console.log(JSON.stringify(value));
const trace = details => appendFileSync(${JSON.stringify(fixtureTrace)}, JSON.stringify(details) + "\n");
const tool = (name, input) => callTool(actionEndpoint("dep-ci-fixture"), name, input, {
  signal: AbortSignal.timeout(5000),
});
const extractMarker = text => [...new Set(text.match(/DEP-CI-(?:ALPHA|BRAVO)-[a-f0-9]{12}/g) ?? [])];
if (process.argv[2] === "exec") {
  const markers = extractMarker(process.argv.at(-1));
  if (markers.length !== 1) throw Error("Expected one work-order marker in worker prompt");
  await tool("task_report", { state: "done", summary: "checked", draft: "worker result: " + markers[0] });
  emit({ type: "thread.started", thread_id: "fixture-worker" });
  emit({ type: "item.completed", item: { type: "agent_message", text: "done" } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
} else {
  let seq = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const req = JSON.parse(line);
    if (req.id == null) continue;
    if (req.method === "turn/start" || req.method === "turn/steer") {
      const steering = req.method === "turn/steer";
      const text = req.params.input.map(part => part.text ?? "").join("");
      const id = "fixture-turn-" + ++seq;
      emit({ id: req.id, result: {} });
      if (!steering) emit({ method: "turn/started", params: { turn: { id } } });
      trace({ method: req.method, report: text.includes("[task report]"), inbox: text.includes("[daemon inbox]"), markers: extractMarker(text).length });
      try {
        if (text.includes("[task report]")) {
          const report = /\[task report\][^\n]*?\btask=(t\d+)\b/.exec(text);
          const [, reportedMessage, decision_id] = /^origin: [^\n]*?\bmsg=(\S*) event=(dep-task-\S+-a1)(?=\s|$)/m.exec(text) ?? [];
          // The PoC non-chat envelope has reply_route, but no message object.
          // Derive the intended synthetic target from our test protocol to
          // exercise Vika's public action, not a direct connector send.
          const key = /^dep-task-([1-9][0-9]*-[a-f0-9-]{36})-a1$/.exec(decision_id ?? "")?.[1];
          const message_id = reportedMessage || (key && key + ":a1");
          const markdown = text.split("\n").find(part => part.startsWith("| worker result: "))?.slice(2);
          if (!report || !message_id || !decision_id || !markdown) throw Error("Missing report ID, origin, or draft");
          try {
            await tool("reply_message", { source: "dep", message_id, decision_id, markdown, task_ids: [report[1]] });
            trace({ delivery: "accepted" });
          } catch (error) {
            if (!error.message.includes("non-chat event can only notify the owner")) throw error;
            trace({ delivery: "owner_only", missingMessageId: !reportedMessage });
          }
        } else if (extractMarker(text).length) {
          const events = [...text.matchAll(/ event=(dep-task-\S+-a1)(?=\s|$)/g)];
          if (events.length !== 1 || extractMarker(text).length !== 1) throw Error("Unexpected work-order input");
          await tool("task_create", { trigger_ids: [events[0][1]], title: "CI work order" });
        }
        if (!steering) emit({ method: "turn/completed", params: { turn: { id, status: "completed" } } });
      } catch (error) {
        trace({ method: req.method, error: error.message });
        if (!steering) emit({ method: "turn/completed", params: { turn: { id, status: "failed", error: { message: error.message } } } });
      }
      continue;
    }
    const result = req.method === "thread/start" || req.method === "thread/resume"
      ? { thread: { id: "fixture-thread" } } : req.method === "model/list" ? { data: [] } : {};
    emit({ id: req.id, result });
  }
}
`, { mode: 0o700 });
  const port = await reservePort();
  const env = { PATH: process.env.PATH, HOME: home, OV_SUPERAGENT_CONFIG: manifest };
  await writeFile(manifest, JSON.stringify({ version: 1, defaultInstance: id,
    env: { OV_SUPERAGENT_DRY_RUN: "false", CODEX_BIN: modelHandshake }, agents: [{
      id, displayName: id, channel: "dep", connectors: ["dep"], port, dataDir, workspace,
      ovConfig, ovAutoRecall: false, scheduler: "workers", model: "codex",
      externalConnectors: [{ id: "dep", command: process.execPath,
        args: [join(bridgeDir, "connector.mjs")], prompt: join(bridgeDir, "connector-prompt.md") }]
    }]
  }));
  const core = start(join(upstream, "packages/daemon/src/main.mjs"), env);
  await awaitHealth(port, core, x => x.connectors?.dep?.running === true);
  assert.ok((await stat(join(dataDir, "actions.sock"))).isSocket());
  const bridgePort = await reservePort();
  const token = randomBytes(32).toString("hex");
  // Provision the expected marker independently before the bridge starts.
  // A value just observed in /health is not proof of which instance we chose.
  const expectedBinding = randomUUID();
  await writeFile(join(dataDir, ".dep-binding-id"), expectedBinding + "\n", { mode: 0o600, flag: "wx" });
  const bridge = start(join(bridgeDir, "platform-bridge.mjs"), {
    ...env, DEP_RUNTIME_DATA: dataDir, DEP_BRIDGE_PORT: String(bridgePort),
    DEP_BRIDGE_TOKEN: token, DEP_ENGINE_URL: "http://127.0.0.1:" + port,
  });
  const { binding } = await awaitHealth(bridgePort, bridge, x => x.ready === true, token);
  assert.equal(binding, expectedBinding);
  console.log("Real daemon and bridge ready:", id);
  return { id, core, bridgePort, token, binding: expectedBinding, dataDir, workspace, fixtureTrace };
}
function enqueue(target, binding, { key, title, text }) {
  return fetch("http://127.0.0.1:" + target.bridgePort + "/work-orders", {
    method: "POST", signal: AbortSignal.timeout(6000),
    headers: { authorization: "Bearer " + target.token, "x-dep-binding": binding,
      "content-type": "application/json" },
    body: JSON.stringify({ key, title, text }),
  });
}
function eventsFor(target, ...keys) {
  const db = new DatabaseSync(join(target.dataDir, "superagent.sqlite3"), { readOnly: true });
  try {
    return db.prepare(`SELECT event_id, event_json FROM connector_events
      WHERE source = 'dep' AND event_id IN (?, ?) ORDER BY event_id`)
      .all(...keys.map(key => "dep-task-" + key + "-a1"));
  } finally { db.close(); }
}
async function waitForOwnEvent(target, own, other) {
  for (let i = 0; i < 40; i++) {
    const observed = eventsFor(target, own.key, other.key);
    if (observed.length > 0) {
      assert.equal(observed.length, 1);
      assert.equal(observed[0].event_id, "dep-task-" + own.key + "-a1");
      assert.ok(observed[0].event_json.includes(own.text));
      assert.ok(!observed[0].event_json.includes(other.text));
      return;
    }
    await delay(250);
  }
  throw Error("Vika did not persist its assigned test event: " + target.id);
}
function workOrder(target, key, binding = target.binding, token = target.token) {
  return fetch("http://127.0.0.1:" + target.bridgePort + "/work-orders/" + key, {
    signal: AbortSignal.timeout(2500),
    headers: { authorization: "Bearer " + token, "x-dep-binding": binding },
  });
}
async function waitForOwnResult(target, own) {
  const expected = "worker result: " + own.text;
  let last = "not observed";
  for (let i = 0; i < 120; i++) {
    const response = await workOrder(target, own.key);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.binding, target.binding);
    assert.equal(payload.key, own.key);
    assert.ok(payload.orders.length <= 1, "One native task per work order");
    last = "native status=" + (payload.orders[0]?.status ?? "none") + ", deliveries=" + payload.delivered.length;
    if (payload.orders[0]?.status === "done") {
      const attempts = (await readFile(target.fixtureTrace, "utf8").catch(() => "")).split("\n");
      if (!attempts.some(line => line.includes('"delivery":"owner_only"'))) {
        await delay(250);
        continue;
      }
      assert.ok(attempts.some(line => line.includes('"missingMessageId":true')));
      assert.ok(!attempts.some(line => line.includes('"delivery":"accepted"')));
      assert.equal(payload.orders[0].id, "t1");
      assert.equal(payload.orders[0].draft, expected);
      assert.deepEqual(payload.delivered, []);
      return;
    }
    await delay(250);
  }
  console.error("Synthetic fixture trace:", target.id, await readFile(target.fixtureTrace, "utf8").catch(() => "unavailable"));
  throw Error("No completed native task and confirmed non-chat reply refusal for " + target.id + " (" + last + ")");
}
function platform(args, extra = {}, input) {
  return execFileSync(process.execPath, [cli, ...args], {
    env: { PATH: process.env.PATH, HOME: root, DEP_NODE_DB: platformDb, ...extra },
    input, encoding: "utf8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}
async function webOrder(origin, account, memberId) {
  const call = (path, values, cookie) => fetch(new URL(path, origin), {
    method: values ? "POST" : "GET", body: values ? new URLSearchParams(values) : undefined,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(values ? { Origin: origin } : {}) },
    redirect: "manual", signal: AbortSignal.timeout(8000),
  });
  const login = await call("/login", { username: account.username, password: account.password });
  assert.equal(login.status, 303);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(/^dep_node_session_\d+=[\w-]{43}$/.test(cookie ?? ""), "Expected a session cookie");
  const form = await call("/conversations", null, cookie);
  assert.equal(form.status, 200);
  const requestId = /name="requestId" value="([^"]+)"/.exec(await form.text())?.[1];
  assert.ok(requestId, "Own authorized employee must have a dispatch form");
  const instruction = "DEP-CI-" + account.id.toUpperCase() + "-" + randomBytes(6).toString("hex");
  const response = await call("/conversations", { memberId, requestId, instruction }, cookie);
  assert.equal(response.status, 303);
  const anchor = /^\/conversations#(dispatch-[\w-]{43})$/.exec(response.headers.get("location") ?? "")?.[1];
  assert.ok(anchor, "Expected a public anchor from confirmed dispatch");

  const db = new DatabaseSync(platformDb, { readOnly: true });
  let persisted;
  try {
    db.exec("PRAGMA busy_timeout = 2500");
    persisted = db.prepare(`SELECT i.id, i.attempt_nonce, i.title, i.instruction
      FROM dispatch_public_anchors k JOIN dispatch_intents i ON i.id = k.intent_id
      JOIN dispatch_acceptances a ON a.intent_id = i.id
      WHERE k.anchor = ? AND i.member_id = ?`).get(anchor, memberId);
  } finally { db.close(); }
  assert.equal(persisted?.instruction, instruction, "Expected the platform's own confirmed dispatch record");
  return { key: persisted.id + "-" + persisted.attempt_nonce, title: persisted.title, text: instruction, anchor,
    http: (path, values) => call(path, values, cookie) };
}

async function verifyPageReport(own, other) {
  const result = await own.http("/tasks/refresh-report", { anchor: own.anchor });
  assert.equal(result.status, 303);
  assert.equal(result.headers.get("location"), "/tasks/detail?anchor=" + own.anchor);
  const page = await own.http("/tasks/detail?anchor=" + own.anchor);
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.ok(body.includes("worker result: " + own.text), "Page must show the verified report body");
  assert.ok(!body.includes(other.text), "Report page must not show the other instance's evidence");
  assert.equal((await own.http("/tasks/detail?anchor=" + other.anchor)).status, 404);
}

try {
  const probe = createServer();
  probe.listen(join(root, "probe.sock"));
  await once(probe, "listening");
  await new Promise((ok, fail) => probe.close(e => e ? fail(e) : ok()));
  console.log("Unix socket probe passed");
  const a = await instance("alpha");
  const b = await instance("bravo");
  assert.notEqual(a.binding, b.binding);
  const accounts = [a, b].map(({ id }) => ({ id, username: "owner." + id, password: randomBytes(18).toString("hex") }));
  for (const { id, username, password } of accounts) {
    platform(["create-account", username, id], {}, password + "\n");
    platform(["register-member", username, "employee", id, "vika-" + id]);
  }
  const dbIds = await Promise.all([a, b].map(async ({ dataDir }) => {
    const { dev, ino } = await stat(join(dataDir, "superagent.sqlite3"), { bigint: true });
    return `${dev}:${ino}`;
  }));
  assert.notEqual(...dbIds, "The real daemons must open different SQLite files");

  const manifest = join(root, "platform-inventory.json");
  const rows = [a, b].map(({ id, workspace, dataDir, bridgePort, binding }) => ({
    bindingKey: "vika-" + id, runtimeId: id, workspace, dataDir, bridgePort, expectedBinding: binding,
  }));
  const saveInventory = (instances = rows) => writeFile(manifest, JSON.stringify({ version: 1, instances }), { mode: 0o600 });
  const check = (owner, alias, token) => platform(["check-member-inventory", "owner." + owner, "vika-" + alias,
    manifest], { DEP_BRIDGE_TOKEN: token });
  await saveInventory();
  for (const target of [a, b]) assert.equal(check(target.id, target.id, target.token), "bridge-confirmed");
  assert.throws(() => check(a.id, b.id, b.token), e => e.status === 1 && e.stderr.includes("该账号没有登记此实例标识"));
  assert.throws(() => check(a.id, a.id, b.token), e => e.status === 1 && e.stdout.trim() === "authorization-failed");
  await saveInventory([{ ...rows[0], expectedBinding: randomUUID() }, rows[1]]);
  assert.throws(() => check(a.id, a.id, a.token), e => e.status === 1 && e.stdout.trim() === "binding-mismatch");
  await saveInventory([rows[0], { ...rows[1], workspace: rows[0].dataDir }]);
  assert.throws(() => check(b.id, b.id, b.token), e => e.status === 1 && e.stderr.includes("目录重叠"));
  await saveInventory();
  console.log("The Node preflight confirmed provisioned markers and rejected wrong owner, credentials, marker, and overlapping directories.");
  const approvals = join(root, "approvals.json");
  await writeFile(approvals, JSON.stringify([a, b].map((target, index) => ({
    spaceId: index + 1, memberId: index + 1, generation: 1, bindingKey: "vika-" + target.id,
    port: target.bridgePort, expectedBinding: target.binding, token: target.token,
  }))), { mode: 0o600, flag: "wx" });
  const webPort = await reservePort();
  const web = start(cli, { PATH: process.env.PATH, HOME: root, DEP_NODE_DB: platformDb,
    DEP_NODE_PORT: String(webPort), DEP_NODE_DISPATCH_APPROVALS: approvals });
  for (let i = 0;; i++) {
    const response = await fetch("http://127.0.0.1:" + webPort + "/login",
      { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (response?.ok) { await response.text(); break; }
    assert.ok(i < 80 && web.exitCode === null, "Node web entry did not start");
    await delay(125);
  }
  const origin = "http://127.0.0.1:" + webPort;
  const [alphaOrder, bravoOrder] = await Promise.all(accounts.map((account, index) =>
    webOrder(origin, account, index + 1)));
  assert.notEqual(alphaOrder.anchor, bravoOrder.anchor);
  assert.equal((await enqueue(b, a.binding, alphaOrder)).status, 409);
  await Promise.all([waitForOwnEvent(a, alphaOrder, bravoOrder), waitForOwnEvent(b, bravoOrder, alphaOrder)]);
  assert.equal((await enqueue(a, a.binding, alphaOrder)).status, 202);
  assert.equal((await enqueue(a, a.binding, { ...alphaOrder, text: "different-payload" })).status, 409);
  await waitForOwnEvent(a, alphaOrder, bravoOrder);
  await waitForOwnEvent(b, bravoOrder, alphaOrder);
  console.log("Both live daemons accepted and stored only their own synthetic event; conflicting retry rejected.");
  await Promise.all([waitForOwnResult(a, alphaOrder), waitForOwnResult(b, bravoOrder)]);
  for (const [target, other, ownOrder, otherOrder] of [[a, b, alphaOrder, bravoOrder], [b, a, bravoOrder, alphaOrder]]) {
    assert.equal((await workOrder(target, ownOrder.key, target.binding, other.token)).status, 401);
    assert.equal((await workOrder(target, ownOrder.key, other.binding)).status, 409);
    const response = await workOrder(target, otherOrder.key);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual([result.orders, result.delivered], [[], []]);
    const config = { port: target.bridgePort, expectedBinding: target.binding, token: target.token };
    const report = await readVikaRoundResult(config, ownOrder.key);
    assert.equal(report.state, "result");
    assert.equal(report.taskId, "t1");
    assert.equal(report.round, 1);
    assert.equal(report.draft, "worker result: " + ownOrder.text);
    assert.deepEqual(await readVikaRoundResult(config, otherOrder.key), { state: "not-observed" });
  }
  await Promise.all([verifyPageReport(alphaOrder, bravoOrder), verifyPageReport(bravoOrder, alphaOrder)]);
  console.log("Node web submitted both work orders and displayed only the corresponding verified reports.");
  console.log("Both real daemons independently ran native t1 and exposed only their own full draft via the bridge. Native non-chat replies were refused on both.");
  await stop(b.core);
  assert.equal((await get(b.bridgePort, b.token)).status, 503);
  assert.throws(() => check(b.id, b.id, b.token), e => e.status === 1 && e.stdout.trim() === "not-ready");
  assert.equal(check(a.id, a.id, a.token), "bridge-confirmed");
  console.log("Two real instances: independent binding, wrong owner and cross-instance access rejected, alpha stays ready after bravo stops.");
} finally {
  await Promise.allSettled(children.map(stop));
  await rm(root, { recursive: true, force: true });
}
