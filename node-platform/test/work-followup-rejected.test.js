import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { conversationDispatch } from "../src/conversation-dispatch.js";
import { openStore } from "../src/store.js";

test("explicitly rejected follow-up does not lock later rounds; unconfirmed still does", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-followup-rejected-"));
  const store = openStore(join(dir, "platform.sqlite"));
  const binding = randomUUID();
  const token = randomBytes(32).toString("base64url");
  let mode = 412;
  const posts = [];
  const bridge = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => body += chunk);
    request.on("end", () => {
      const input = JSON.parse(body);
      posts.push(input);
      if (mode === 202) {
        const key = decodeURIComponent(request.url.split("/").pop());
        response.writeHead(202, { "Content-Type": "application/json" })
          .end(JSON.stringify({ queued: true, binding, key, seq: input.seq }));
      } else {
        response.writeHead(mode, { "Content-Type": "application/json" }).end("{}");
      }
    });
  });
  await once(bridge.listen(0, "127.0.0.1"), "listening");
  t.after(async () => {
    await new Promise(resolve => { bridge.close(resolve); bridge.closeAllConnections(); });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-rejected"));
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-rejected",
    port: bridge.address().port, expectedBinding: binding, token };
  const { intent } = store.recordDispatchIntent(1, {
    memberId: 1, requestId: randomUUID(), title: "原始工单", instruction: "模型前一轮的真实输入"
  }, approval);
  const proof = { intentId: intent.id, bindingGeneration: 1, attemptKey: intent.attemptKey, bridgeBinding: binding };
  assert.equal(store.recordDispatchAcceptance(1, proof), "recorded");
  assert.equal(store.recordDispatchResult(1, proof, { state: "result", taskId: "t1", round: 1,
    reportId: 1, summary: "synthetic summary", draft: "原报告" }), "recorded");
  const { anchor } = store.conversationsForSpace(1)[0];
  const dispatch = conversationDispatch(store, [approval]);
  const rows = () => store.workFollowupsForSpace(1, intent.id);

  // Bridge explicitly refuses before queueing: terminal, not reserved.
  assert.equal(await dispatch.startFollowup(1, anchor, randomUUID(), "第一条补充要求"), "capability-unavailable");
  assert.equal(rows()[0].state, "rejected");

  // Capability restored: a different follow-up opens a new round based on
  // the original report, skipping the rejected seq as its base.
  mode = 202;
  assert.equal(await dispatch.startFollowup(1, anchor, randomUUID(), "更正后的补充要求"), "queued");
  assert.equal(posts.length, 2);
  assert.equal(posts[1].seq, 2);
  assert.equal(posts[1].baseSeq, 0);
  assert.equal(posts[1].round, 1);
  assert.equal(rows()[0].state, "queued");

  // While a round is queued, no parallel round may open.
  assert.equal(await dispatch.startFollowup(1, anchor, randomUUID(), "并发补充"), "blocked");
  assert.equal(posts.length, 2);

  // Finish round 2, then an unconfirmed submission stays reserved and
  // blocks new rounds until reconciled under its original seq.
  assert.equal(store.markWorkFollowup(1, intent.id, 2, { state: "result", taskId: "t1", round: 2,
    reportId: 2, summary: "s", draft: "第二轮报告" }), true);
  mode = 503;
  assert.equal(await dispatch.startFollowup(1, anchor, randomUUID(), "结果未知的补充"), "unconfirmed");
  assert.equal(rows()[0].state, "reserved");
  assert.equal(await dispatch.startFollowup(1, anchor, randomUUID(), "又一条补充"), "blocked");
  assert.equal(posts.length, 3);

  // Retrying the original seq after recovery queues that same round.
  mode = 202;
  assert.equal(await dispatch.retryFollowup(1, anchor, 3), "queued");
  assert.equal(posts[3].seq, 3);
  assert.equal(posts[3].baseSeq, 2);
});

test("rejected follow-up can resubmit under its requestId only while latest", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-followup-reopen-"));
  const store = openStore(join(dir, "platform.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const binding = randomUUID();
  assert.ok(store.createAccount("owner", "owner", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("owner", "employee", "隔离员工", "followup-reopen"));
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "followup-reopen",
    port: 1, expectedBinding: binding, token: randomBytes(32).toString("base64url") };
  const { intent } = store.recordDispatchIntent(1, {
    memberId: 1, requestId: randomUUID(), title: "原始工单", instruction: "输入"
  }, approval);
  const proof = { intentId: intent.id, bindingGeneration: 1, attemptKey: intent.attemptKey, bridgeBinding: binding };
  store.recordDispatchAcceptance(1, proof);
  store.recordDispatchResult(1, proof, { state: "result", taskId: "t1", round: 1,
    reportId: 1, summary: "s", draft: "原报告" });

  const requestId = randomUUID();
  const first = store.reserveWorkFollowup(1, intent.id, requestId, "补充要求");
  assert.equal(first.item.state, "reserved");
  assert.equal(store.markWorkFollowup(1, intent.id, 1, { state: "rejected" }), true);
  // Same requestId + same text reopens the same seq.
  const reopened = store.reserveWorkFollowup(1, intent.id, requestId, "补充要求");
  assert.equal(reopened.item.seq, 1);
  assert.equal(reopened.item.state, "reserved");
  // Once queued, rejection is no longer deniable.
  assert.equal(store.markWorkFollowup(1, intent.id, 1, { state: "queued" }), true);
  assert.equal(store.markWorkFollowup(1, intent.id, 1, { state: "rejected" }), false);
});
