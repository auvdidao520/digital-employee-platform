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

function page(commentRoute) {
  const messages = [], requests = [];
  const app = { _html: "", writes: 0,
    set innerHTML(v) { this._html = v; ++this.writes; }, get innerHTML() { return this._html; } };
  const commentBox = { value: "草稿留言" };
  const sandbox = {
    app, document: { getElementById: id => id === "inComment" ? commentBox : null },
    esc: x => String(x ?? ""), alert: m => messages.push(m), toast() {}, animateBars() {},
    fetch: async (path, init = {}) => {
      const url = path.replace(/^\/dep/, "");
      requests.push([url, init.method || "GET"]);
      if (url === "/api/tasks/7" && !init.method) return { json: async () => detail() };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      if (url === "/api/tasks/7/comments") return commentRoute();
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { messages, requests, app, commentBox, sandbox };
}

test("business rejection keeps the comment draft and does not reload detail", async () => {
  const p = page(async () => ({ json: async () => ({ code: 1, msg: "留言被拒绝" }) }));
  await settle();
  const writes = p.app.writes;
  await p.sandbox.sendComment();
  assert.deepEqual(p.messages, ["留言被拒绝"]);
  assert.equal(p.commentBox.value, "草稿留言");
  assert.equal(p.app.writes, writes);
  assert.equal(p.requests.filter(([u]) => u === "/api/tasks/7").length, 1);
});

test("network failure keeps the comment draft and shows an error", async () => {
  const p = page(async () => { throw new Error("offline"); });
  await settle();
  const writes = p.app.writes;
  await p.sandbox.sendComment();
  assert.match(p.messages.join("\n"), /offline|发送失败/);
  assert.equal(p.commentBox.value, "草稿留言");
  assert.equal(p.app.writes, writes);
});

test("successful save clears the draft and reloads detail", async () => {
  const p = page(async () => ({ json: async () => ({ code: 0, data: {} }) }));
  await settle();
  await p.sandbox.sendComment();
  assert.equal(p.commentBox.value, "");
  assert.equal(p.requests.filter(([u]) => u === "/api/tasks/7").length, 2);
});
