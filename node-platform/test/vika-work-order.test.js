import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { readVikaWorkOrder } from "../src/vika-work-order.js";

const alpha = "11223344-aabb-ccdd-eeff-123456789abc";
const bravo = "11223345-aabb-ccdd-eeff-123456789abc";
const key = "1-02223344-aabb-ccdd-eeff-123456789abc";
const token = "test-only-bridge-token-000001xxxxxxxx";
const row = draft => ({ id: "t1", status: "done", summary: "checked", question: null, draft });
const body = (binding, orders) => ({ binding, key, orders, delivered: [] });
async function bridge(t, handle) {
  const server = createServer(handle).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server.address().port;
}

test("same t1 in two instances retains full result within its address and binding", async t => {
  const open = async (binding, text) => ({
    port: await bridge(t, (req, res) => {
      assert.equal(req.method, "GET");
      assert.equal(req.url, "/work-orders/" + key);
      if (req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
      if (req.headers["x-dep-binding"] !== binding) return res.writeHead(409).end();
      res.end(JSON.stringify(body(binding, [row(text)])));
    }), token, expectedBinding: binding
  });
  const a = await open(alpha, "alpha private draft\n第二行");
  const b = await open(bravo, "bravo private draft");
  assert.deepEqual(await Promise.all([readVikaWorkOrder(a, key), readVikaWorkOrder(b, key)]), [
    { state: "observed", order: row("alpha private draft\n第二行") },
    { state: "observed", order: row("bravo private draft") }
  ]);
  assert.deepEqual(await readVikaWorkOrder({ ...b, expectedBinding: a.expectedBinding }, key), { state: "binding-mismatch" });
  assert.deepEqual(await readVikaWorkOrder({ ...a, token: token + "-bad" }, key), { state: "authorization-failed" });
});

test("does not expose body or confuse no native task, ambiguous result and a mismatched reply", async t => {
  let payload = body(alpha, []);
  const port = await bridge(t, (_, res) => res.end(JSON.stringify(payload)));
  const read = () => readVikaWorkOrder({ port, token, expectedBinding: alpha }, key);
  assert.deepEqual(await read(), { state: "not-observed" });
  payload = body(alpha, [row("one"), row("two")]);
  assert.deepEqual(await read(), { state: "ambiguous" });
  payload = body(bravo, [row("foreign")]);
  assert.deepEqual(await read(), { state: "binding-mismatch" });
  payload = { ...body(alpha, [row("foreign")]), key: key.replace("1-", "2-") };
  assert.deepEqual(await read(), { state: "unavailable" });
  payload = body(alpha, [{ ...row("invalid"), id: "t1\n" }]);
  assert.deepEqual(await read(), { state: "unavailable" });
  payload = body(alpha, [{ ...row("invalid"), status: "unknown" }]);
  assert.deepEqual(await read(), { state: "unavailable" });
  payload = body(alpha, [row("x".repeat(512 * 1024))]);
  assert.deepEqual(await read(), { state: "unavailable" });
});

test("invalid route keys never contact the bridge; HTTP errors and stalled responses fail closed", async t => {
  let behavior = res => res.writeHead(503).end();
  let requests = 0;
  const port = await bridge(t, (_, res) => { requests++; behavior(res); });
  const cfg = { port, token, expectedBinding: alpha };
  for (const bad of [key + "\n", key + "/../health", "../../health", "x", 1]) {
    await assert.rejects(readVikaWorkOrder(cfg, bad), TypeError);
  }
  assert.equal(requests, 0);
  // The work-order endpoint does not check runtime readiness.
  assert.deepEqual(await readVikaWorkOrder(cfg, key), { state: "unavailable" });
  behavior = res => res.writeHead(302, { Location: "http://127.0.0.1:1/" }).end();
  assert.deepEqual(await readVikaWorkOrder(cfg, key), { state: "unavailable" });
  behavior = res => res.write('{"orders":');
  assert.deepEqual(await readVikaWorkOrder(cfg, key, { timeoutMs: 100 }), { state: "unavailable" });
});
