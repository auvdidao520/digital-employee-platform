import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";
import { tokenDigest, sessionCookieName } from "../src/auth.js";

// The locked failure page must carry the exact original submission so the
// user can retry under the same request id even when no dispatch record was
// ever created (initial write failed) or acceptance recording failed after
// the bridge already received the order.
function retryFields(page) {
  const names = ["memberId", "requestId", "attachmentName", "attachmentContent"];
  const fields = {};
  const unescape = value => value.replaceAll("&quot;", '"').replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  for (const [, name, value] of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    if (!names.includes(name)) continue;
    assert.equal(fields[name], undefined, `duplicate hidden field ${name}`);
    fields[name] = unescape(value);
  }
  const instruction = page.match(/<textarea name="instruction" hidden>\n([\s\S]*?)<\/textarea>/);
  if (instruction) fields.instruction = unescape(instruction[1]);
  return fields;
}

test("派工初次写库失败后可按原编号原样重试，不产生重复工单", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-initial-write-retry-"));
  const file = join(dir, "work.sqlite");
  const store = openStore(file);
  const fault = new DatabaseSync(file);
  t.after(() => { fault.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const principal = { accountId: 1, spaceId: 1, username: "retry.owner", displayName: "Owner" };
  assert.ok(store.createAccount(principal.username, principal.displayName,
    { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember(principal.username, "employee", "Worker", "retry-fixture"));
  const token = randomBytes(32).toString("base64url");
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "retry-fixture",
    port: 0, expectedBinding: randomUUID(), token: randomUUID() + randomUUID() };
  const sent = [];
  const bridge = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    sent.push(body);
    const receipt = { queued: true, key: body.key, binding: approval.expectedBinding };
    if (body.attachment) {
      receipt.attachmentDigest = createHash("sha256")
        .update(Buffer.from(body.attachment.content, "base64")).digest("hex");
    }
    return response.writeHead(202, { "Content-Type": "application/json" }).end(JSON.stringify(receipt));
  });
  await once(bridge.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  approval.port = bridge.address().port;
  t.mock.method(console, "error", () => {});
  const server = createPlatformServer({
    ...store,
    principalForSession: digest => tokenDigest(token) === digest ? principal : undefined
  }, [approval]);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const cookie = sessionCookieName(server.address().port) + "=" + token;
  const post = fields => fetch(base + "/conversations", {
    method: "POST", headers: { Origin: base, Cookie: cookie },
    body: new URLSearchParams(fields), redirect: "manual"
  });

  // 1. The intent INSERT itself fails: no record, no bridge request, but the
  // 502 page must still offer an exact retry under the same request id.
  const attachment = Buffer.from("初次写库失败也要保留的附件\n");
  const fields = { memberId: "1", requestId: randomUUID(),
    instruction: "初次写库失败 <重试> & \"原样\"\n第二行",
    attachmentName: "原附件.txt", attachmentContent: attachment.toString("base64") };
  fault.exec(`CREATE TRIGGER fail_dispatch_intent BEFORE INSERT ON dispatch_intents
    BEGIN SELECT RAISE(ABORT, 'synthetic initial write failure'); END`);
  const failed = await post(fields);
  assert.equal(failed.status, 502);
  const failedPage = await failed.text();
  assert.match(failedPage, /接收未确认。重试会使用同一次派工编号。/);
  assert.equal(sent.length, 0);
  assert.equal(store.conversationsForSpace(1).length, 0);
  assert.deepEqual(retryFields(failedPage), fields);

  fault.exec("DROP TRIGGER fail_dispatch_intent");
  const retried = await post(retryFields(failedPage));
  assert.equal(retried.status, 303);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, fields.instruction);
  assert.deepEqual(sent[0].attachment,
    { name: fields.attachmentName, content: fields.attachmentContent });
  assert.equal(store.conversationsForSpace(1).length, 1);

  // Resubmitting the same form again reuses the recorded acceptance instead
  // of creating a second order.
  const repeated = await post(fields);
  assert.equal(repeated.status, 303);
  assert.equal(repeated.headers.get("Location"), retried.headers.get("Location"));
  assert.equal(sent.length, 1);
  assert.equal(store.conversationsForSpace(1).length, 1);

  // 2. Acceptance recording fails after the bridge received the order: the
  // outcome is unknown to the user, so the same exact retry must reconcile
  // under the original attempt key rather than opening a new order.
  const unknown = { memberId: "1", requestId: randomUUID(), instruction: "入账结果未知\r\n第二行" };
  fault.exec(`CREATE TRIGGER fail_dispatch_acceptance BEFORE INSERT ON dispatch_acceptances
    BEGIN SELECT RAISE(ABORT, 'synthetic acceptance write failure'); END`);
  const unconfirmed = await post(unknown);
  assert.equal(unconfirmed.status, 502);
  const unconfirmedPage = await unconfirmed.text();
  assert.deepEqual(retryFields(unconfirmedPage), unknown);
  assert.equal(sent.length, 2);

  fault.exec("DROP TRIGGER fail_dispatch_acceptance");
  const reconciled = await post(retryFields(unconfirmedPage));
  assert.equal(reconciled.status, 303);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].key, sent[1].key);
  assert.equal(store.conversationsForSpace(1).length, 2);
});
