import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

test("会话历史中接收未确认的记录可按原编号重试并保留筛选返回", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-history-retry-"));
  const store = openStore(join(dir, "work.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const principal = { accountId: 1, spaceId: 1, username: "history.owner", displayName: "Owner" };
  assert.ok(store.createAccount(principal.username, principal.displayName,
    { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember(principal.username, "employee", "Worker", "history-fixture"));
  const token = randomBytes(32).toString("base64url");
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "history-fixture",
    port: 0, expectedBinding: randomUUID(), token: randomUUID() + randomUUID() };
  const sent = [];
  let allowReceipt = false;
  const bridge = createServer(async (request, response) => {
    assert.equal(request.headers["x-dep-binding"], approval.expectedBinding);
    assert.equal(request.url, "/work-orders");
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    sent.push(body);
    return response.writeHead(allowReceipt ? 202 : 503, { "Content-Type": "application/json" }).end(
      JSON.stringify({ queued: true, key: body.key, binding: approval.expectedBinding }));
  });
  await once(bridge.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  approval.port = bridge.address().port;
  function seed(title, accepted) {
    const { intent } = store.recordDispatchIntent(1, {
      memberId: 1, requestId: randomUUID(), title, instruction: "synthetic history detail"
    }, approval);
    const proof = { intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: intent.attemptKey, bridgeBinding: approval.expectedBinding };
    if (accepted) assert.equal(store.recordDispatchAcceptance(1, proof), "recorded");
    return { proof, anchor: store.conversationsForSpace(1).find(row => row.title === title).anchor };
  }
  const unknown = seed("History unconfirmed", false);
  const accepted = seed("History accepted", true);
  t.mock.method(console, "error", () => {});
  const server = createPlatformServer({
    ...store,
    principalForSession: digest => tokenDigest(token) === digest ? principal : undefined
  }, [approval]);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, base = "http://127.0.0.1:" + port;
  const cookie = sessionCookieName(port) + "=" + token;
  const get = path => fetch(base + path, { headers: { Cookie: cookie }, redirect: "manual" });

  const history = await (await get("/conversations/history?q=History")).text();
  assert.match(history, /History unconfirmed.*接收未确认/s);
  const detailHref = history.match(/href="([^"]+)"><strong>History unconfirmed<\/strong>/)?.[1]
    .replaceAll("&amp;", "&");
  assert.ok(detailHref, "history row links the unconfirmed record");
  const detailUrl = new URL(detailHref, base);
  assert.equal(detailUrl.pathname, "/conversations/detail");
  assert.equal(detailUrl.searchParams.get("anchor"), unknown.anchor);
  assert.equal(detailUrl.searchParams.get("history"), "q=History");
  const acceptedHref = history.match(/href="([^"]+)"><strong>History accepted<\/strong>/)?.[1]
    .replaceAll("&amp;", "&");
  assert.equal(new URL(acceptedHref, base).pathname, "/tasks/detail");

  const detail = await get(detailHref);
  assert.equal(detail.status, 200);
  const detailPage = await detail.text();
  assert.match(detailPage, /<form method="post" action="\/conversations\/retry">/);
  assert.match(detailPage, new RegExp(`<input type="hidden" name="anchor" value="${unknown.anchor}">`));
  assert.match(detailPage, /<input type="hidden" name="history" value="q=History">/);
  assert.match(detailPage, /href="\/conversations\/history\?q=History">返回会话历史/);

  const retry = () => fetch(base + "/conversations/retry", {
    method: "POST", headers: { Origin: base, Cookie: cookie },
    body: new URLSearchParams({ anchor: unknown.anchor, history: "q=History" }), redirect: "manual"
  });
  const failed = await retry();
  assert.equal(failed.status, 502);
  const failedPage = await failed.text();
  assert.match(failedPage, /<form method="post" action="\/conversations\/retry">/);
  assert.match(failedPage, /href="\/conversations\/history\?q=History">返回会话历史/);

  allowReceipt = true;
  const success = await retry();
  assert.equal(success.status, 303);
  const location = success.headers.get("Location");
  const landed = new URL(location, base);
  assert.equal(landed.pathname, "/tasks/detail");
  assert.equal(landed.searchParams.get("anchor"), unknown.anchor);
  assert.equal(landed.searchParams.get("history"), "q=History");
  assert.deepEqual(sent.map(input => input.key),
    [unknown.proof.attemptKey, unknown.proof.attemptKey]);
  assert.match(await (await get(location)).text(),
    /href="\/conversations\/history\?q=History">返回会话历史/);
});
