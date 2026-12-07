import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const upstream = resolve(process.argv[2]);
const project = resolve(process.argv[3] ?? ".");
const bridgeDir = join(project, "tools/dep-connector-poc");
const cli = join(project, "node-platform/src/main.js");
const root = await mkdtemp(join(tmpdir(), "dep-vika-"));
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
  // No model credentials or requests: this fixture only answers the startup handshake.
  await writeFile(modelHandshake, [
    "#!" + process.execPath,
    'import { createInterface } from "node:readline";',
    'const lines = createInterface({ input: process.stdin });',
    'for await (const line of lines) {',
    '  const req = JSON.parse(line);',
    '  if (req.id == null) continue;',
    '  const result = req.method === "initialize" ? {} :',
    '    req.method === "thread/start" ? { thread: { id: "fixture-thread" } } : null;',
    '  const error = { code: -32601, message: "Only startup handshake is supported" };',
    '  console.log(JSON.stringify({ id: req.id, ...(result ? { result } : { error }) }));',
    '}',
  ].join("\n") + "\n", { mode: 0o700 });
  const port = await reservePort();
  const env = { PATH: process.env.PATH, HOME: home, OV_SUPERAGENT_CONFIG: manifest };
  await writeFile(manifest, JSON.stringify({ version: 1, defaultInstance: id,
    env: { OV_SUPERAGENT_DRY_RUN: "true", CODEX_BIN: modelHandshake }, agents: [{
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
  const bridge = start(join(bridgeDir, "platform-bridge.mjs"), {
    ...env, DEP_RUNTIME_DATA: dataDir, DEP_BRIDGE_PORT: String(bridgePort),
    DEP_BRIDGE_TOKEN: token, DEP_ENGINE_URL: "http://127.0.0.1:" + port,
  });
  const { binding } = await awaitHealth(bridgePort, bridge, x => x.ready === true, token);
  console.log("Real daemon and bridge ready:", id);
  return { id, core, bridgePort, token, binding, dataDir };
}
function enqueue(target, binding, order) {
  return fetch("http://127.0.0.1:" + target.bridgePort + "/work-orders", {
    method: "POST", signal: AbortSignal.timeout(6000),
    headers: { authorization: "Bearer " + target.token, "x-dep-binding": binding,
      "content-type": "application/json" },
    body: JSON.stringify(order),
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
function platform(args, extra = {}, input) {
  return execFileSync(process.execPath, [cli, ...args], {
    env: { PATH: process.env.PATH, HOME: root, DEP_NODE_DB: join(root, "platform.sqlite"), ...extra },
    input, encoding: "utf8", timeout: 10000, stdio: ["pipe", "pipe", "pipe"],
  }).trim();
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
  for (const { id } of [a, b]) {
    platform(["create-account", "owner." + id, id], {}, randomBytes(18).toString("hex") + "\n");
    platform(["register-member", "owner." + id, "employee", id, "vika-" + id]);
  }
  function check(owner, alias, target, binding = target.binding, token = target.token) {
    return platform(["check-member-bridge", "owner." + owner, "vika-" + alias,
      String(target.bridgePort), binding], { DEP_BRIDGE_TOKEN: token });
  }
  assert.equal(check(a.id, a.id, a), "bridge-confirmed");
  assert.equal(check(b.id, b.id, b), "bridge-confirmed");
  assert.throws(() => check(a.id, b.id, b), e => e.status === 1 && e.stderr.includes("该账号没有登记此实例标识"));
  assert.throws(() => check(a.id, a.id, b, a.binding), e => e.status === 1 && e.stdout.trim() === "binding-mismatch");
  assert.equal((await get(b.bridgePort, a.token)).status, 401);
  const alphaOrder = { key: "1-" + randomUUID(), title: "Alpha smoke", text: "synthetic-work-for-alpha" };
  const bravoOrder = { key: "1-" + randomUUID(), title: "Bravo smoke", text: "synthetic-work-for-bravo" };
  assert.equal((await enqueue(b, a.binding, alphaOrder)).status, 409);
  const accepted = await Promise.all([enqueue(a, a.binding, alphaOrder), enqueue(b, b.binding, bravoOrder)]);
  assert.deepEqual(accepted.map(response => response.status), [202, 202]);
  for (const response of accepted) await response.json();
  await Promise.all([waitForOwnEvent(a, alphaOrder, bravoOrder), waitForOwnEvent(b, bravoOrder, alphaOrder)]);
  assert.equal((await enqueue(a, a.binding, alphaOrder)).status, 202);
  assert.equal((await enqueue(a, a.binding, { ...alphaOrder, text: "different-payload" })).status, 409);
  await waitForOwnEvent(a, alphaOrder, bravoOrder);
  await waitForOwnEvent(b, bravoOrder, alphaOrder);
  console.log("Both live daemons accepted and stored only their own synthetic event; conflicting retry rejected.");
  await stop(b.core);
  assert.equal((await get(b.bridgePort, b.token)).status, 503);
  assert.equal(check(a.id, a.id, a), "bridge-confirmed");
  console.log("Two real instances: independent binding, wrong owner and cross-instance access rejected, alpha stays ready after bravo stops.");
} finally {
  await Promise.allSettled(children.map(stop));
  await rm(root, { recursive: true, force: true });
}
