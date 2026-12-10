import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";
import { workFollowupHref } from "../src/work-followups.js";

test("follow-up history pages back to the first round instead of hiding rounds older than the latest ten", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const binding = randomUUID();
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-paging"));
  // Port 1 is never contacted: rounds are reserved and finished locally.
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-paging",
    port: 1, expectedBinding: binding, token: randomBytes(32).toString("base64url") };
  const { intent } = store.recordDispatchIntent(1, {
    memberId: 1, requestId: randomUUID(), title: "原始工单", instruction: "输入"
  }, approval);
  const proof = { intentId: intent.id, bindingGeneration: 1, attemptKey: intent.attemptKey, bridgeBinding: binding };
  assert.equal(store.recordDispatchAcceptance(1, proof), "recorded");
  assert.equal(store.recordDispatchResult(1, proof, { state: "result", taskId: "t1", round: 1,
    reportId: 1, summary: "s", draft: "原报告" }), "recorded");
  const { anchor } = store.conversationsForSpace(1)[0];

  for (let seq = 1; seq <= 25; seq++) {
    assert.equal(store.reserveWorkFollowup(1, intent.id, randomUUID(), "第" + seq + "条追问").item.seq, seq);
    assert.equal(store.markWorkFollowup(1, intent.id, seq, {
      state: "result", taskId: "t1", round: seq + 1, reportId: seq + 1,
      summary: "s", draft: "第" + seq + "轮报告"
    }), true);
  }

  const session = randomBytes(32).toString("base64url");
  const principal = { spaceId: 1, accountId: 1, username: "owner", displayName: "owner" };
  const app = createPlatformServer(
    { ...store, principalForSession: digest => digest === tokenDigest(session) ? principal : null },
    [approval]);
  await once(app.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => app.close(resolve)));
  const port = app.address().port, base = "http://127.0.0.1:" + port;
  const headers = { Cookie: sessionCookieName(port) + "=" + session };
  const get = async query => {
    const page = await fetch(base + "/tasks/followups?" + new URLSearchParams({ anchor, ...query }), { headers });
    return { status: page.status, html: await page.text() };
  };

  // Default page keeps the latest ten and links to earlier rounds; the
  // send form lives here because the latest round has a result.
  const first = await get({});
  assert.equal(first.status, 200);
  assert.match(first.html, /追问 25</);
  assert.match(first.html, /追问 16</);
  assert.doesNotMatch(first.html, /追问 15</);
  assert.match(first.html, /第 1 \/ 3 页（共 25 条）/);
  assert.match(first.html, /查看更早的追问/);
  assert.match(first.html, /page=2/);
  assert.doesNotMatch(first.html, /查看较新的追问/);
  assert.match(first.html, /发送追问/);

  const second = await get({ page: "2" });
  assert.equal(second.status, 200);
  assert.match(second.html, /追问 15</);
  assert.match(second.html, /追问 6</);
  assert.doesNotMatch(second.html, /追问 25</);
  assert.doesNotMatch(second.html, /追问 5</);
  assert.match(second.html, /查看较新的追问/);
  assert.match(second.html, /查看更早的追问/);
  assert.match(second.html, /page=3/);
  // Older pages are for reading history; sending stays on the first page.
  assert.doesNotMatch(second.html, /发送追问/);

  // The earliest rounds and their reports are reachable again.
  const third = await get({ page: "3" });
  assert.equal(third.status, 200);
  assert.match(third.html, /追问 5</);
  assert.match(third.html, /追问 1</);
  assert.match(third.html, /第1条追问/);
  assert.match(third.html, /第1轮报告/);
  assert.match(third.html, /查看较新的追问/);
  assert.doesNotMatch(third.html, /查看更早的追问/);

  // A page past the stored history clamps to the last real page.
  const clamped = await get({ page: "5" });
  assert.equal(clamped.status, 200);
  assert.match(clamped.html, /追问 1</);
  assert.match(clamped.html, /第 3 \/ 3 页/);

  for (const page of ["0", "6", "abc", "1.5", "-1"]) {
    assert.equal((await get({ page })).status, 400, "page=" + page);
  }

  // Paging links keep the return entry alongside the page number.
  assert.equal(workFollowupHref("a", { name: "triage", value: "all" }, 2),
    "/tasks/followups?anchor=a&triage=all&page=2");
  assert.equal(workFollowupHref("a", null, 1), "/tasks/followups?anchor=a");
});
