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
const detail = (task = {}) => ({ code: 0, data: {
  task: { title: "T", status: "执行中", content: "c", priority: "中", ...task },
  steps: [], comments: [], subtasks: [], performance: null, agentContext: null } });

function page(stepRoute, task) {
  const messages = [], requests = [];
  const app = { _html: "", writes: 0,
    set innerHTML(v) { this._html = v; ++this.writes; }, get innerHTML() { return this._html; } };
  const stepBox = { value: "草稿步骤" };
  const sandbox = {
    app, document: { getElementById: id => id === "inStep" ? stepBox : null },
    esc: x => String(x ?? ""), alert: m => messages.push(m), toast() {}, animateBars() {},
    fetch: async (path, init = {}) => {
      const url = path.replace(/^\/dep/, "");
      requests.push([url, init.method || "GET", init.body]);
      if (url === "/api/tasks/7" && !init.method) return { json: async () => detail(task) };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      if (url === "/api/tasks/7/steps") return stepRoute();
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { messages, requests, app, stepBox, sandbox };
}

test("business rejection keeps the step draft and does not reload detail", async () => {
  const p = page(async () => ({ json: async () => ({ code: 1, msg: "步骤被拒绝" }) }));
  await settle();
  const writes = p.app.writes;
  await p.sandbox.appendStep();
  assert.deepEqual(p.messages, ["步骤被拒绝"]);
  assert.equal(p.stepBox.value, "草稿步骤");
  assert.equal(p.app.writes, writes);
  assert.equal(p.requests.filter(([u]) => u === "/api/tasks/7").length, 1);
  assert.deepEqual(JSON.parse(p.requests.find(([u]) => u === "/api/tasks/7/steps")[2]),
    { content: "草稿步骤" });
});

test("network failure keeps the step draft and shows an error", async () => {
  const p = page(async () => { throw new Error("offline"); });
  await settle();
  const writes = p.app.writes;
  await p.sandbox.appendStep();
  assert.match(p.messages.join("\n"), /offline|追加步骤失败/);
  assert.equal(p.stepBox.value, "草稿步骤");
  assert.equal(p.app.writes, writes);
});

test("successful save clears the draft and reloads detail", async () => {
  const p = page(async () => ({ json: async () => ({ code: 0, data: {} }) }));
  await settle();
  await p.sandbox.appendStep();
  assert.equal(p.stepBox.value, "");
  assert.deepEqual(p.messages, []);
  assert.equal(p.requests.filter(([u]) => u === "/api/tasks/7").length, 2);
});

test("append-step control only renders for non-native work orders", async () => {
  const manual = page(async () => ({ json: async () => ({ code: 0, data: {} }) }));
  await settle();
  assert.match(manual.app.innerHTML, /id="inStep"/);
  assert.match(manual.app.innerHTML, /onclick="appendStep\(this\)"/);

  const native = page(async () => ({ json: async () => ({ code: 0, data: {} }) }),
    { nativeStage: "running" });
  await settle();
  assert.doesNotMatch(native.app.innerHTML, /id="inStep"/);
  assert.doesNotMatch(native.app.innerHTML, /追加步骤/);
});
