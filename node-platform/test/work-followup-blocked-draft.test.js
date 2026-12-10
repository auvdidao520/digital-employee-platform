import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";

test("follow-up refused while another tab's round is pending keeps the rejected draft copyable", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const binding = randomUUID();
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-blocked-draft"));
  // Port 1 is never contacted: the pending round is seeded through the store
  // and the concurrent submission is refused locally before any enqueue.
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-blocked-draft",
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

  // First tab's follow-up is queued and still pending.
  assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第一标签页的追问").item.seq, 1);
  assert.equal(store.markWorkFollowup(1, intent.id, 1, { state: "queued" }), true);

  // A plain visit shows no draft section.
  const visit = await fetch(base + "/tasks/followups?" + new URLSearchParams({ anchor }), { headers });
  assert.equal(visit.status, 200);
  assert.doesNotMatch(await visit.text(), /未入队的追问草稿/);

  // Second tab submits a different draft without refreshing: refused with
  // 409, nothing enqueued, but the draft stays on the error page to copy.
  const draft = "第二标签页草稿 <勿丢> & 保留";
  const refused = await fetch(base + "/tasks/followups/action", {
    redirect: "manual", method: "POST", headers: { ...headers, Origin: base },
    body: new URLSearchParams({ anchor, operation: "send", requestId: randomUUID(), instruction: draft })
  });
  assert.equal(refused.status, 409);
  const html = await refused.text();
  assert.match(html, /上一条追问尚未确认结果，不能并发再开一轮/);
  assert.match(html, /未入队的追问草稿/);
  assert.match(html, /第二标签页草稿 &lt;勿丢&gt; &amp; 保留/);
  // The draft is read-only: no compose form resends it on the user's behalf.
  assert.doesNotMatch(html, /发送追问/);

  const rows = store.workFollowupsForSpace(1, intent.id);
  assert.deepEqual(rows.map(row => [row.seq, row.state, row.instruction]),
    [[1, "queued", "第一标签页的追问"]]);
});
