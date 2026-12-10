import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { historyFilters } from "../src/conversation-history.js";
import { openStore } from "../src/store.js";
import { conversationHistoryPage } from "../src/views.js";

test("会话历史分开显示接收回执与已核实的终态，未核实任务不被标记为停止", t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-history-terminal-"));
  const store = openStore(join(dir, "work.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.ok(store.createAccount("history.owner", "历史验证", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("history.owner", "employee", "历史员工", "history-fixture"));
  const bridgeBinding = randomUUID();
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "history-fixture", port: 31002, expectedBinding: bridgeBinding };
  function seed(title, terminalState) {
    const { intent } = store.recordDispatchIntent(1, {
      memberId: 1, requestId: randomUUID(), title, instruction: "记录已观察的结果"
    }, approval);
    const receipt = { intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: intent.attemptKey, bridgeBinding };
    assert.equal(store.recordDispatchAcceptance(1, receipt), "recorded");
    if (terminalState) {
      assert.equal(store.recordDispatchTerminalObservation(1, receipt, terminalState, 1700000000000), true);
    }
  }
  seed("历史已停止", "stopped");
  seed("历史已退回", "handed-back");
  seed("历史无结果", "ended-without-result");
  seed("历史未核实", null);

  const filters = historyFilters(new URLSearchParams());
  const data = store.conversationHistoryForSpace(1, filters);
  assert.deepEqual(Object.fromEntries(data.rows.map(row => [row.title, row.terminalState])), {
    "历史已停止": "stopped",
    "历史已退回": "handed-back",
    "历史无结果": "ended-without-result",
    "历史未核实": null
  });
  const page = conversationHistoryPage({ displayName: "历史验证" }, data, filters);
  assert.match(page, /历史已停止<\/strong><\/a>\s*<p>历史员工 · 已接收 · 原实例已确认停止 ·/);
  assert.match(page, /历史已退回<\/strong><\/a>\s*<p>历史员工 · 已接收 · 原实例确认退回任务 ·/);
  assert.match(page, /历史无结果<\/strong><\/a>\s*<p>历史员工 · 已接收 · 原实例已结束，未给出成功报告 ·/);
  assert.match(page, /历史未核实<\/strong><\/a>\s*<p>历史员工 · 已接收 ·/);
  assert.doesNotMatch(page, /历史未核实[^<]*原实例/);

  const filtered = store.conversationHistoryForSpace(1, historyFilters(new URLSearchParams({ q: "历史已停止" })));
  assert.deepEqual(filtered.rows.map(row => [row.title, row.terminalState]), [["历史已停止", "stopped"]]);
  const archived = store.conversationHistoryForSpace(1, historyFilters(new URLSearchParams({ state: "archived" })));
  assert.deepEqual(archived.rows, []);
});
