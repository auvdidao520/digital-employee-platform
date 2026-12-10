import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { historyFilters } from "../src/conversation-history.js";
import { openStore } from "../src/store.js";

test("会话历史标题搜索对非 ASCII 字母同样忽略大小写，分页与原始标题不变", t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-history-search-"));
  const store = openStore(join(dir, "work.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.ok(store.createAccount("search.owner", "搜索验证", { salt: randomBytes(16), hash: randomBytes(64) }));
  assert.ok(store.registerMember("search.owner", "employee", "搜索员工", "search-fixture"));
  function seed(title) {
    const { intent } = store.recordDispatchIntent(1, {
      memberId: 1, requestId: randomUUID(), title, instruction: "保留正文"
    });
    const receipt = { intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: intent.attemptKey, bridgeBinding: randomUUID() };
    assert.equal(store.recordDispatchAcceptance(1, receipt), "recorded");
  }
  seed("École 公共资料 ABC");
  const search = q => store.conversationHistoryForSpace(1, historyFilters(new URLSearchParams({ q })));
  for (const q of ["ÉCOLE", "école", "École", "e\u0301cole", "ABC", "abc", "公共资料"]) {
    assert.deepEqual(search(q).rows.map(row => row.title), ["École 公共资料 ABC"], q);
  }
  assert.deepEqual(search("不存在").rows, []);
  assert.deepEqual(search("").rows.map(row => row.title), ["École 公共资料 ABC"]);

  for (let index = 0; index < 101; index++) seed("École 分页 " + index);
  const first = search("école");
  assert.equal(first.rows.length, 100);
  assert.ok(first.nextCursor);
  const second = store.conversationHistoryForSpace(1,
    historyFilters(new URLSearchParams({ q: "ÉCOLE", cursor: first.nextCursor })));
  assert.equal(second.rows.length, 2);
  assert.equal(second.nextCursor, null);
  assert.ok(second.rows.some(row => row.title === "École 公共资料 ABC"));
  const seen = new Set([...first.rows, ...second.rows].map(row => row.anchor));
  assert.equal(seen.size, 102);
});
