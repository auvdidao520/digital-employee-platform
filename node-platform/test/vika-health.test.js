import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { probeVikaBridge } from "../src/vika-health.js";

import { openStore } from "../src/store.js";

const original = "12345678-abcd-1234-abcd-1234567890ab";
const replacement = "87654321-abcd-1234-abcd-1234567890ab";
const token = "not-a-real-secret-used-for-testing";

async function listen(t, handle) {
  const server = createServer(handle).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}

test("health confirms only an authenticated, ready bridge with the expected marker", async t => {
  const port = await listen(t, (req, res) => {
    if (req.url !== "/health") return res.writeHead(404).end();
    if (req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
    res.end(JSON.stringify({ ready: true, binding: original }));
  });
  assert.equal(await probeVikaBridge({ port, token, expectedBinding: original }), "bridge-confirmed");
  assert.equal(await probeVikaBridge({ port, token, expectedBinding: replacement }), "binding-mismatch");
  assert.equal(await probeVikaBridge({ port, token: token + "-wrong", expectedBinding: original }), "authorization-failed");
});

test("unavailable, invalid, oversized or stalled responses never confirm", async t => {
  let behavior = res => res.writeHead(503).end();
  const port = await listen(t, (_, res) => behavior(res));
  const config = { port, token, expectedBinding: original };
  assert.equal(await probeVikaBridge(config), "not-ready");
  behavior = res => res.end('{"ready":false}');
  assert.equal(await probeVikaBridge(config), "not-ready");
  behavior = res => res.end('{"ready":"true"}');
  assert.equal(await probeVikaBridge(config), "unavailable");
  behavior = res => res.end("{}");
  assert.equal(await probeVikaBridge(config), "unavailable");
  behavior = res => res.end(Buffer.concat([
    Buffer.from(JSON.stringify({ ready: true, binding: original }).slice(0, -1) + ',"extra":"'),
    Buffer.from([255]), Buffer.from('"}')
  ]));
  assert.equal(await probeVikaBridge(config), "unavailable");
  behavior = res => res.end("not JSON");
  assert.equal(await probeVikaBridge(config), "unavailable");
  behavior = res => res.end(JSON.stringify({ ready: true, binding: original, padding: " ".repeat(5000) }));
  assert.equal(await probeVikaBridge(config), "unavailable");
  behavior = res => res.write('{"ready":');
  assert.equal(await probeVikaBridge(config, { timeoutMs: 75 }), "unavailable");
});

test("redirects are not followed and nonnumeric ports are rejected", async t => {
  let received = false;
  const other = await listen(t, (_, res) => { received = true; res.end(); });
  const port = await listen(t, (_, res) => res.writeHead(302, { Location: `http://127.0.0.1:${other}/` }).end());
  const config = { port, token, expectedBinding: original };
  assert.equal(await probeVikaBridge(config), "unavailable");
  assert.equal(received, false);
  await assert.rejects(probeVikaBridge({ ...config, port: "127.0.0.1:5" }), TypeError);
});

test("admin command checks account ownership before contacting a bridge", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-vika-health-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, "test.sqlite");
  const store = openStore(filename);
  try {
    for (const owner of ["owner.a", "owner.b"]) {
      assert.equal(store.createAccount(owner, owner, { salt: Buffer.alloc(16), hash: Buffer.alloc(64) }), true);
    }
    assert.equal(store.registerMember("owner.a", "employee", "A employee", "worker.a"), true);
  } finally {
    store.close();
  }
  let requests = 0;
  const port = await listen(t, (req, res) => {
    requests++;
    if (req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
    res.end(JSON.stringify({ ready: true, binding: original }));
  });
  const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));
  let proxyRequests = 0;
  const proxy = await listen(t, (_, res) => { proxyRequests++; res.writeHead(502).end(); });
  const proxyUrl = `http://127.0.0.1:${proxy}`;
  const run = (owner, database = filename) => promisify(execFile)(process.execPath,
    [entry, "check-member-bridge", owner, "worker.a", String(port), original],
    { env: {
      ...process.env, DEP_NODE_DB: database, DEP_BRIDGE_TOKEN: token,
      NODE_USE_ENV_PROXY: "1", HTTP_PROXY: proxyUrl, http_proxy: proxyUrl, NO_PROXY: "", no_proxy: ""
    } });
  await assert.rejects(run("owner.b"), /该账号没有登记此实例标识/);
  assert.equal(requests, 0);
  assert.equal((await run("owner.a")).stdout.trim(), "bridge-confirmed");
  assert.equal(requests, 1);
  assert.equal(proxyRequests, 0);

  const absent = join(dir, "uncreated", "absent.sqlite");
  await assert.rejects(run("owner.a", absent));
  assert.equal(existsSync(join(dir, "uncreated")), false);

  const old = new DatabaseSync(filename);
  old.exec("DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; DROP TABLE team_admin_audit; DROP TABLE team_expansion_reviewers; DROP TABLE team_expansion_requests; DROP TABLE team_employee_quotas; DROP TABLE dispatch_attachments; DROP TABLE dispatch_destinations; DROP TABLE dispatch_results; DROP TABLE dispatch_acceptances; DROP TABLE dispatch_intents; DROP TABLE vika_bindings; DROP TABLE team_members; PRAGMA user_version = 1");
  old.close();
  await assert.rejects(run("owner.a"), /拒绝打开非本平台或版本不兼容的数据库/);
  const check = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(check.prepare("PRAGMA user_version").get().user_version, 1);
    assert.equal(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'team_members'").get(), undefined);
  } finally { check.close(); }
  assert.equal(requests, 1);
  assert.equal(proxyRequests, 0);
});

test("inventory preflight selects only the registered instance and refuses stale or conflicting state", { timeout: 15_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-member-preflight-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, "platform.sqlite");
  const inventory = join(dir, "inventory.json");
  const store = openStore(filename);
  try {
    for (const own of ["owner.a", "owner.b"]) {
      assert.equal(store.createAccount(own, own, { salt: Buffer.alloc(16), hash: Buffer.alloc(64) }), true);
      assert.equal(store.registerMember(own, "employee", own, "worker." + own.at(-1)), true);
    }
  } finally { store.close(); }

  const observed = [];
  let archiveDuringProbe = false;
  let marker = original;
  const targetPort = await listen(t, (req, res) => {
    observed.push(["a", req.url]);
    if (req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
    if (archiveDuringProbe) {
      const db = new DatabaseSync(filename);
      try { db.exec("UPDATE vika_bindings SET state = 'archived' WHERE binding_key = 'worker.a'"); }
      finally { db.close(); }
    }
    res.end(JSON.stringify({ ready: true, binding: marker }));
  });
  const otherPort = await listen(t, (req, res) => {
    observed.push(["b", req.url]);
    res.writeHead(401).end();
  });
  const rows = [["b", otherPort, replacement], ["a", targetPort, original]].map(([suffix, bridgePort, expectedBinding]) => {
    const workspace = join(dir, suffix + "-work"), dataDir = join(dir, suffix + "-data");
    mkdirSync(workspace);
    mkdirSync(dataDir);
    return { bindingKey: "worker." + suffix, runtimeId: suffix + "-runtime", workspace, dataDir, bridgePort, expectedBinding };
  });
  const save = (instances = rows) => writeFileSync(inventory, JSON.stringify({ version: 1, instances }));
  const run = (owner = "owner.a", credential = token) => promisify(execFile)("npm",
    ["run", "--silent", "member:check-inventory", "--", owner, "worker.a", inventory],
    { cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, DEP_NODE_DB: filename, DEP_BRIDGE_TOKEN: credential } });
  const safe = (output, forbidden) => forbidden.every(raw => !output.includes(raw));
  await assert.rejects(run("owner.b"), error => /该账号没有登记此实例标识/.test(error.stderr) &&
    safe(error.stdout + error.stderr, [inventory, "owner.b", "worker.a", token]));
  assert.deepEqual(observed, []);

  save([rows[0]]);
  await assert.rejects(run(), /部署清单没有登记此实例标识/);
  save([rows[0], { ...rows[1], workspace: rows[0].dataDir }]);
  await assert.rejects(run(), /目录重叠/);
  assert.deepEqual(observed, []);

  save();
  const before = readFileSync(filename);
  assert.equal((await run()).stdout.trim(), "bridge-confirmed");
  assert.deepEqual(observed, [["a", "/health"]]);
  assert.deepEqual(readFileSync(filename), before);
  await assert.rejects(run("owner.a", token + "-wrong"), error => error.stdout.trim() === "authorization-failed");

  marker = replacement;
  await assert.rejects(run(), error => error.stdout.trim() === "binding-mismatch");
  assert.deepEqual(readFileSync(filename), before);

  marker = original;
  archiveDuringProbe = true;
  await assert.rejects(run(), error => error.stdout.trim() === "" &&
    /该账号没有登记此实例标识/.test(error.stderr) && safe(error.stderr, [dir, original, replacement, token]));
  assert.deepEqual(observed, Array.from({ length: 4 }, () => ["a", "/health"]));
});
