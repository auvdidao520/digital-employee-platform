import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createPrivateKnowledge } from "../src/private-knowledge.js";
import { publishedKnowledgeReads } from "../src/published-knowledge.js";

const importName = n =>
  `import-${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}.md`;

function reads(files, publishedTitles) {
  const knowledge = {
    bindingForSpace: () => ({ scope: "scope-1" }),
    list: async () => ({ state: "ready", files }),
    read: async () => ({ state: "ready", body: "正文" })
  };
  const store = {
    publishedKnowledgeTitle: (spaceId, name, scope) =>
      spaceId === 1 && scope === "scope-1" ? publishedTitles[name] ?? null : null
  };
  return publishedKnowledgeReads(knowledge, store);
}

test("40 条未发布导入占满时已发布资料仍展示（Issue #363）", async () => {
  const published = importName(999);
  const files = [
    ...Array.from({ length: 40 }, (_, i) => ({ name: importName(i), summary: "" })),
    { name: published, summary: "已发布" }
  ];
  const data = await reads(files, { [published]: "已发布资料" }).list(1, "");
  assert.equal(data.state, "ready");
  assert.deepEqual(data.files.map(f => f.name), [published]);
  assert.equal(data.files[0].title, "已发布资料");
});

test("未发布资料不可见且展示上限在过滤后施加（Issue #363）", async () => {
  const files = [
    ...Array.from({ length: 5 }, (_, i) => ({ name: importName(i), summary: "" })),
    ...Array.from({ length: 45 }, (_, i) => ({ name: `doc-${i}.md`, summary: "" }))
  ];
  const data = await reads(files, {}).list(1, "");
  assert.equal(data.files.length, 40);
  assert.ok(data.files.every(f => f.name.startsWith("doc-")));
});

test("目录接口 41 条时首页仍展示排在未发布导入之后的已发布资料（Issue #363）", async t => {
  const prefix = "viking://user/alice/resources/digital-employee";
  const rows = [
    ...Array.from({ length: 40 }, (_, i) => ({ uri: `${prefix}/${importName(i)}` })),
    { uri: `${prefix}/published.md`, abstract: "已发布" }
  ];
  const bridge = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    res.writeHead(200, { "Content-Type": "application/json" });
    if (url.pathname === "/health") {
      return res.end(JSON.stringify({ status: "ok", healthy: true, auth_mode: "api_key",
        role: "user", account_id: "acct", user_id: "alice" }));
    }
    assert.equal(url.pathname, "/api/v1/fs/ls");
    res.end(JSON.stringify({ status: "ok", result: rows }));
  });
  await once(bridge.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  const knowledge = createPrivateKnowledge({ port: bridge.address().port,
    spaces: [{ spaceId: 1, account: "acct", user: "alice", apiKey: "k".repeat(32) }] });
  const store = { publishedKnowledgeTitle: () => null };
  const data = await publishedKnowledgeReads(knowledge, store).list(1, "");
  assert.equal(data.state, "ready");
  assert.deepEqual(data.files.map(f => f.name), ["published.md"]);
});

test("空间隔离：其他空间的已发布标题不放行（Issue #363）", async () => {
  const published = importName(7);
  const data = await reads([{ name: published, summary: "" }], { [published]: "标题" }).list(2, "");
  assert.deepEqual(data.files, []);
});
