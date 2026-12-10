import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";

test("50th follow-up result shows the round limit instead of a send form or a wait-for-previous message", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const binding = randomUUID();
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-limit"));
  // Port 1 is never contacted: every submission below is refused locally
  // (previous round unfinished, then round limit) before any enqueue.
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-limit",
    port: 1, expectedBinding: binding, token: randomBytes(32).toString("base64url") };
  const { intent } = store.recordDispatchIntent(1, {
    memberId: 1, requestId: randomUUID(), title: "原始工单", instruction: "输入"
  }, approval);
  const proof = { intentId: intent.id, bindingGeneration: 1, attemptKey: intent.attemptKey, bridgeBinding: binding };
  assert.equal(store.recordDispatchAcceptance(1, proof), "recorded");
  assert.equal(store.recordDispatchResult(1, proof, { state: "result", taskId: "t1", round: 1,
    reportId: 1, summary: "s", draft: "原报告" }), "recorded");
  const { anchor } = store.conversationsForSpace(1)[0];

  const session = randomBytes(32).toString("base64url");
  const principal = { spaceId: 1, accountId: 1, username: "owner", displayName: "owner" };
  const app = createPlatformServer(
    { ...store, principalForSession: digest => digest === tokenDigest(session) ? principal : null },
    [approval]);
  await once(app.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => app.close(resolve)));
  const port = app.address().port, base = "http://127.0.0.1:" + port;
  const headers = { Cookie: sessionCookieName(port) + "=" + session };
  const send = () => fetch(base + "/tasks/followups/action", {
    redirect: "manual", method: "POST", headers: { ...headers, Origin: base },
    body: new URLSearchParams({ anchor, operation: "send", requestId: randomUUID(), instruction: "再追问一条" })
  });
  const finish = seq => assert.equal(store.markWorkFollowup(1, intent.id, seq, {
    state: "result", taskId: "t1", round: seq + 1, reportId: seq + 1,
    summary: "s", draft: "第" + seq + "轮报告"
  }), true);

  // Below the limit, an unfinished previous round keeps the original
  // concurrency message.
  assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第一条追问").item.seq, 1);
  const blocked = await send();
  assert.equal(blocked.status, 409);
  assert.match(await blocked.text(), /上一条追问尚未确认结果，不能并发再开一轮/);
  finish(1);

  for (let seq = 2; seq <= 50; seq++) {
    assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第" + seq + "条追问").item.seq, seq);
    finish(seq);
  }

  // The 50th round has a report: the page states the limit, offers no send
  // form, and still shows the existing records.
  const page = await fetch(base + "/tasks/followups?" + new URLSearchParams({ anchor }), { headers });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /原工单追问已达 50 轮上限，不能再发送新追问；已有记录仍可查看/);
  assert.doesNotMatch(html, /发送追问/);
  assert.match(html, /追问 50/);
  assert.match(html, /第50轮报告/);

  // A direct over-limit submission gets the concrete limit reason, writes
  // nothing, and is not misreported as waiting for the previous round.
  assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第五十一条").state, "limit");
  const overLimit = await send();
  assert.equal(overLimit.status, 409);
  const overLimitHtml = await overLimit.text();
  assert.match(overLimitHtml, /原工单追问已达 50 轮上限/);
  assert.doesNotMatch(overLimitHtml, /上一条追问尚未确认结果/);
  assert.equal(store.workFollowupsForSpace(1, intent.id)[0].seq, 50);
});
