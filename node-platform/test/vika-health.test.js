import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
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
  const run = owner => promisify(execFile)(process.execPath,
    [entry, "check-member-bridge", owner, "worker.a", String(port), original],
    { env: { ...process.env, DEP_NODE_DB: filename, DEP_BRIDGE_TOKEN: token } });
  await assert.rejects(run("owner.b"), /该账号没有登记此实例标识/);
  assert.equal(requests, 0);
  assert.equal((await run("owner.a")).stdout.trim(), "bridge-confirmed");
  assert.equal(requests, 1);
});
