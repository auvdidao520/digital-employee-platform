import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";

test("stale rejected follow-up shows no retry button and stale forms report the newer round", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const binding = randomUUID();
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-stale-retry"));
  // Port 1 is never contacted: rounds are driven through the store and the
  // stale submissions below are refused locally before any enqueue.
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-stale-retry",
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
  const page = () => fetch(base + "/tasks/followups?" + new URLSearchParams({ anchor }), { headers });
  const post = fields => fetch(base + "/tasks/followups/action", {
    redirect: "manual", method: "POST", headers: { ...headers, Origin: base },
    body: new URLSearchParams({ anchor, ...fields })
  });

  // Round 1 is explicitly rejected while it is still the latest round:
  // retrying that same round is offered.
  const firstRequestId = randomUUID();
  assert.equal(store.reserveWorkFollowup(1, intent.id, firstRequestId, "第一条追问").item.seq, 1);
  assert.equal(store.markWorkFollowup(1, intent.id, 1, { state: "rejected" }), true);
  const latestRejected = await page();
  assert.equal(latestRejected.status, 200);
  assert.match(await latestRejected.text(), /重试同一条追问/);

  // A newer round is sent instead and finishes with a report. The rejected
  // round 1 is now history only: readable, but no longer retryable, and it
  // must not claim it can be resent.
  assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第二条追问").item.seq, 2);
  assert.equal(store.markWorkFollowup(1, intent.id, 2, { state: "result", taskId: "t1", round: 2,
    reportId: 2, summary: "s", draft: "第二轮报告" }), true);
  const history = await page();
  assert.equal(history.status, 200);
  const historyHtml = await history.text();
  assert.match(historyHtml, /追问 1/);
  assert.match(historyHtml, /第二轮报告/);
  assert.doesNotMatch(historyHtml, /重试同一条追问/);
  assert.doesNotMatch(historyHtml, /可重新发送/);
  // A fresh follow-up can still be sent after the finished round.
  assert.match(historyHtml, /发送追问/);

  // Submitting the stale retry form (old page) is refused with the real
  // reason, not misreported as the previous round still being unfinished,
  // and writes nothing.
  const staleRetry = await post({ operation: "retry", seq: "1" });
  assert.equal(staleRetry.status, 409);
  const staleRetryHtml = await staleRetry.text();
  assert.match(staleRetryHtml, /已有更新的追问轮次，这条旧追问不能再重试/);
  assert.doesNotMatch(staleRetryHtml, /上一条追问尚未确认结果/);

  // Resubmitting the stale round under its original requestId gets the
  // same concrete reason instead of reopening out of order.
  const staleResubmit = await post({ operation: "send", requestId: firstRequestId, instruction: "第一条追问" });
  assert.equal(staleResubmit.status, 409);
  const staleResubmitHtml = await staleResubmit.text();
  assert.match(staleResubmitHtml, /已有更新的追问轮次，这条旧追问不能再重试/);
  assert.doesNotMatch(staleResubmitHtml, /上一条追问尚未确认结果/);

  const rows = store.workFollowupsForSpace(1, intent.id);
  assert.deepEqual(rows.map(row => [row.seq, row.state]), [[2, "result"], [1, "rejected"]]);
});
