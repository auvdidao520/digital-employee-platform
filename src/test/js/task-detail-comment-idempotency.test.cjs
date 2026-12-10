const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/task-detail.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("${taskId}", "7").replaceAll("\\${", "${");
const settle = () => new Promise(resolve => setImmediate(resolve));
const detail = () => ({ code: 0, data: {
  task: { title: "T", status: "已完成", content: "c", priority: "中" },
  steps: [], comments: [], subtasks: [], performance: null, agentContext: null } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function page() {
  const messages = [], posts = [];
  let commentRoute = async () => ({ json: async () => ({ code: 0, data: {} }) });
  let seq = 0;
  const app = { innerHTML: "" };
  const commentBox = { value: "同一条留言" };
  const button = { disabled: false };
  const sandbox = {
    app, document: { getElementById: id => id === "inComment" ? commentBox : null },
    esc: x => String(x ?? ""), alert: m => messages.push(m), toast() {}, animateBars() {},
    crypto: { randomUUID: () => "00000000-0000-4000-8000-" + String(++seq).padStart(12, "0") },
    fetch: async (path, init = {}) => {
      const url = path.replace(/^\/dep/, "");
      if (url === "/api/tasks/7" && !init.method) return { json: async () => detail() };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      if (url === "/api/tasks/7/comments") { posts.push(JSON.parse(init.body)); return commentRoute(); }
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { messages, posts, commentBox, button, sandbox,
    setRoute: r => { commentRoute = r; } };
}

test("double click while sending posts once, with a requestId, button disabled", async () => {
  const p = page();
  await settle();
  let release;
  p.setRoute(() => new Promise(resolve => { release = () => resolve({ json: async () => ({ code: 0, data: {} }) }); }));
  const first = p.sandbox.sendComment(p.button);
  const second = p.sandbox.sendComment(p.button);
  assert.equal(p.posts.length, 1);
  assert.match(p.posts[0].requestId, UUID);
  assert.equal(p.button.disabled, true);
  release();
  await Promise.all([first, second]);
  assert.equal(p.button.disabled, false);
});

test("retry after network failure reuses the same requestId for the same draft", async () => {
  const p = page();
  await settle();
  p.setRoute(async () => { throw new Error("offline"); });
  await p.sandbox.sendComment(p.button);
  assert.equal(p.commentBox.value, "同一条留言");
  p.setRoute(async () => ({ json: async () => ({ code: 0, data: {} }) }));
  await p.sandbox.sendComment(p.button);
  assert.equal(p.posts.length, 2);
  assert.equal(p.posts[1].requestId, p.posts[0].requestId);
});

test("a new comment with identical text after success gets a fresh requestId", async () => {
  const p = page();
  await settle();
  await p.sandbox.sendComment(p.button);
  p.commentBox.value = "同一条留言";
  await p.sandbox.sendComment(p.button);
  assert.equal(p.posts.length, 2);
  assert.notEqual(p.posts[1].requestId, p.posts[0].requestId);
});

test("editing the draft after a failure starts a new requestId", async () => {
  const p = page();
  await settle();
  p.setRoute(async () => ({ json: async () => ({ code: 1, msg: "被拒绝" }) }));
  await p.sandbox.sendComment(p.button);
  p.commentBox.value = "改过的留言";
  p.setRoute(async () => ({ json: async () => ({ code: 0, data: {} }) }));
  await p.sandbox.sendComment(p.button);
  assert.equal(p.posts.length, 2);
  assert.notEqual(p.posts[1].requestId, p.posts[0].requestId);
});
