const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

// Issue #451：工单详情转交名单把已停用员工列为普通人选，提交才告知不能接单。
const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/task-detail.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("${taskId}", "7").replaceAll("\\${", "${");
const settle = () => new Promise(resolve => setImmediate(resolve));

function page(employees) {
  const app = { innerHTML: "" };
  const sandbox = {
    app, document: { getElementById: () => null },
    esc: x => String(x ?? ""), alert() {}, toast() {}, animateBars() {},
    fetch: async path => {
      const url = path.replace(/^\/dep/, "");
      if (url === "/api/tasks/7") return { json: async () => ({ code: 0, data: {
        task: { title: "详情标题", status: "执行中", content: "任务正文", priority: "中" },
        steps: [], comments: [], subtasks: [], performance: null, agentContext: null } }) };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: employees }) };
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return app;
}

test("disabled employee is labelled and disabled in transfer options", async () => {
  const app = page([
    { id: 1, name: "在册甲", status: "空闲" },
    { id: 2, name: "停用乙", status: "停用" }
  ]);
  await settle();
  assert.match(app.innerHTML, /<option value="1">在册甲<\/option>/);
  assert.match(app.innerHTML, /<option value="2" disabled>停用乙（已停用，不能接单）<\/option>/);
  assert.match(app.innerHTML, /转交<\/button>/);
});

test("all employees disabled explains why instead of offering transfer", async () => {
  const app = page([{ id: 2, name: "停用乙", status: "停用" }]);
  await settle();
  assert.match(app.innerHTML, /暂无可转交的员工：在册员工均已停用/);
  assert.doesNotMatch(app.innerHTML, /id="inAssignee"/);
  assert.match(app.innerHTML, /提交审核/);
});

test("empty employee list explains why instead of offering transfer", async () => {
  const app = page([]);
  await settle();
  assert.match(app.innerHTML, /暂无可转交的员工：暂无在册员工/);
  assert.doesNotMatch(app.innerHTML, /id="inAssignee"/);
});
