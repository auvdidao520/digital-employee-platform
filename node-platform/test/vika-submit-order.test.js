import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { submitVikaWorkOrder } from "../src/vika-submit-order.js";

const token = randomUUID() + randomUUID();
const binding = randomUUID();
const order = { key: "1-" + randomUUID(), title: "合成工单", text: "处理本次输入。\n保留第二行。" };
const accepted = { state: "accepted", attemptKey: order.key, bridgeBinding: binding };
const receipt = { queued: true, binding, key: order.key };

async function bridge(t, handle) {
  const server = createServer(handle);
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return { port: server.address().port, token, expectedBinding: binding };
}

test("submission sends only the stable task payload to the bound loopback bridge and validates the receipt", async t => {
  let requests = 0;
  const config = await bridge(t, async (req, res) => {
    requests++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = Buffer.concat(chunks);
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/work-orders");
    assert.equal(req.headers.authorization, "Bearer " + token);
    assert.equal(req.headers["x-dep-binding"], binding);
    assert.equal(req.headers["content-length"], String(payload.length));
    assert.deepEqual(JSON.parse(payload), order);
    res.writeHead(202).end(JSON.stringify(receipt));
  });
  assert.deepEqual(await submitVikaWorkOrder(config, { ...order, ignored: "private" }), accepted);
  for (const invalid of [
    { ...order, key: order.key + "\n" }, { ...order, title: " " }, { ...order, title: "x".repeat(201) },
    { ...order, text: "x".repeat(6001) }, { ...order, text: "\0" }, { ...order, text: "--switch" },
    { ...order, text: "\u0001".repeat(6000) }, { ...order, text: "\ud800" }
  ]) assert.deepEqual(await submitVikaWorkOrder(config, invalid), { state: "invalid-order" });
  await assert.rejects(submitVikaWorkOrder({ ...config, token: "short" }, order), TypeError);
  assert.equal(requests, 1);
});

test("only exact 202, queued flag, key and binding are accepted; redirects never replay", async t => {
  let handler;
  let redirected = 0;
  const other = await bridge(t, (_, res) => { redirected++; res.end(); });
  const config = await bridge(t, (_, res) => handler(res));
  for (const [status, body, state] of [
    [400, "ignored", "rejected"], [413, "ignored", "rejected"],
    [401, "ignored", "authorization-failed"], [403, "ignored", "authorization-failed"],
    [409, "ignored", "conflict"], [503, "ignored", "unconfirmed"], [502, "ignored", "unconfirmed"],
    [200, JSON.stringify(receipt), "unconfirmed"], [404, "ignored", "unconfirmed"],
    [202, JSON.stringify({ ...receipt, queued: false }), "unconfirmed"],
    [202, JSON.stringify({ ...receipt, key: "2-" + randomUUID() }), "unconfirmed"],
    [202, JSON.stringify({ ...receipt, binding: randomUUID() }), "unconfirmed"],
    [202, JSON.stringify({ ...receipt, padding: "x".repeat(4096) }), "unconfirmed"],
    [202, "invalid", "unconfirmed"]
  ]) {
    handler = res => res.writeHead(status).end(body);
    assert.deepEqual(await submitVikaWorkOrder(config, order), { state }, String(status));
  }
  handler = res => res.writeHead(307, { Location: "http://127.0.0.1:" + other.port + "/work-orders" }).end();
  assert.deepEqual(await submitVikaWorkOrder(config, order), { state: "unconfirmed" });
  assert.equal(redirected, 0);
});

test("lost or stalled response does not auto-retry; explicit same-attempt retry sends the same payload", async t => {
  const bodies = [];
  const config = await bridge(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    bodies.push(Buffer.concat(chunks).toString("utf8"));
    if (bodies.length === 1) return res.destroy();
    if (bodies.length === 3) return res.writeHead(202).write('{"queued":');
    res.writeHead(202).end(JSON.stringify(receipt));
  });
  assert.deepEqual(await submitVikaWorkOrder(config, order), { state: "unconfirmed" });
  assert.equal(bodies.length, 1);
  assert.deepEqual(await submitVikaWorkOrder(config, order), accepted);
  assert.equal(bodies[1], bodies[0]);
  assert.deepEqual(await submitVikaWorkOrder(config, order, { timeoutMs: 300 }), { state: "unconfirmed" });
  assert.equal(bodies.length, 3);
});
