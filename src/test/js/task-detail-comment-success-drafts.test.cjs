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

// 受控页面：innerHTML 重建会把各输入框重置为空（模拟真实 DOM），
// 只有页面脚本自己回填的草稿才能活下来。
function page(routes) {
  const messages = [], requests = [];
  const elements = {
    inComment: { value: "" }, inStep: { value: "" }, inDeliverable: { value: "" }
  };
  let comments = [];
  const app = { _html: "",
    set innerHTML(v) {
      this._html = v;
      for (const el of Object.values(elements)) el.value = "";
    },
    get innerHTML() { return this._html; } };
  const sandbox = {
    app, document: { getElementById: id => elements[id] || null },
    esc: x => String(x ?? ""), alert: m => messages.push(m), toast() {}, animateBars() {},
    fetch: async (path, init = {}) => {
      const url = path.replace(/^\/dep/, "");
      requests.push([url, init.method || "GET"]);
      if (url === "/api/tasks/7" && !init.method) return { json: async () => ({ code: 0, data: {
        task: { title: "T", status: "执行中", content: "c", priority: "中" },
        steps: [], comments, subtasks: [], performance: null, agentContext: null } }) };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      if (url === "/api/tasks/7/comments") {
        const r = await routes.comment();
        comments = [{ authorName: "我", createTime: "2026-12-10T22:00", content: "留言正文" }];
        return r;
      }
      if (url === "/api/tasks/7/steps") return routes.step();
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { messages, requests, app, elements, sandbox };
}

test("留言发送成功只清留言本身，产出物与等待期写的步骤草稿保留（#422）", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const p = page({ comment: async () => { await gate; return { json: async () => ({ code: 0, data: {} }) }; } });
  await settle();
  p.elements.inDeliverable.value = "产出物草稿";
  p.elements.inComment.value = "留言正文";
  const sending = p.sandbox.sendComment();
  p.elements.inStep.value = "等待期写的步骤草稿"; // 等待回复期间写、未提交
  release();
  await sending;
  await settle();
  assert.match(p.app.innerHTML, /留言正文/); // 刷新后留言出现
  assert.equal(p.elements.inComment.value, ""); // 已提交的留言清空
  assert.equal(p.elements.inDeliverable.value, "产出物草稿");
  assert.equal(p.elements.inStep.value, "等待期写的步骤草稿");
  assert.deepEqual(p.requests.filter(([, m]) => m === "POST"),
    [["/api/tasks/7/comments", "POST"]]); // 没向步骤/产出接口发请求
});

test("留言等待期间新写的留言草稿不被成功回执清空（#407 同类）", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const p = page({ comment: async () => { await gate; return { json: async () => ({ code: 0, data: {} }) }; } });
  await settle();
  p.elements.inComment.value = "留言正文";
  const sending = p.sandbox.sendComment();
  p.elements.inComment.value = "下一条留言草稿";
  release();
  await sending;
  await settle();
  assert.equal(p.elements.inComment.value, "下一条留言草稿");
  assert.equal(p.requests.filter(([u, m]) => u === "/api/tasks/7" && m === "GET").length, 2);
});

test("追加步骤成功同样保留留言与产出物草稿", async () => {
  const p = page({ step: async () => ({ json: async () => ({ code: 0, data: {} }) }) });
  await settle();
  p.elements.inComment.value = "留言草稿";
  p.elements.inDeliverable.value = "产出物草稿";
  p.elements.inStep.value = "步骤正文";
  await p.sandbox.appendStep();
  await settle();
  assert.equal(p.elements.inStep.value, "");
  assert.equal(p.elements.inComment.value, "留言草稿");
  assert.equal(p.elements.inDeliverable.value, "产出物草稿");
});
