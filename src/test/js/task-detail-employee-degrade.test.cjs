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

function detail(status) {
  return { code: 0, data: {
    task: { title: "详情标题", status, content: "任务正文", priority: "中", deliverable: "最终成果" },
    steps: [{ stepTime: "2026-12-10T10:00:00", content: "历史步骤" }],
    comments: [{ authorName: "甲", createTime: "2026-12-10T11:00:00", content: "已有留言" }],
    subtasks: [], performance: null, agentContext: null } };
}

function page({ status = "已完成", employees, detailRes } = {}) {
  const app = { innerHTML: "" };
  const sandbox = {
    app, document: { getElementById: () => null },
    esc: x => String(x ?? ""), alert() {}, toast() {}, animateBars() {},
    fetch: async path => {
      const url = path.replace(/^\/dep/, "");
      if (url === "/api/tasks/7") return { json: async () => detailRes || detail(status) };
      if (url === "/api/employees") return employees();
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { app, sandbox };
}
const empFail = async () => ({ json: async () => ({ code: 1, msg: "员工列表故障", data: null }) });

test("completed task renders fully when employee list fails with empty data", async () => {
  const p = page({ employees: empFail });
  await settle();
  assert.match(p.app.innerHTML, /详情标题/);
  assert.match(p.app.innerHTML, /最终成果/);
  assert.match(p.app.innerHTML, /已有留言/);
  assert.match(p.app.innerHTML, /历史步骤/);
});

test("in-progress task renders and only the transfer entry degrades", async () => {
  const p = page({ status: "执行中", employees: empFail });
  await settle();
  assert.match(p.app.innerHTML, /详情标题/);
  assert.match(p.app.innerHTML, /转交暂不可用/);
  assert.doesNotMatch(p.app.innerHTML, /id="inAssignee"/);
  assert.match(p.app.innerHTML, /提交审核/);
});

test("employee list network failure does not block detail rendering", async () => {
  const p = page({ employees: async () => { throw new Error("offline"); } });
  await settle();
  assert.match(p.app.innerHTML, /详情标题/);
});

test("transfer select still works when employee list is healthy", async () => {
  const p = page({ status: "执行中",
    employees: async () => ({ json: async () => ({ code: 0, data: [{ id: 3, name: "员工丙" }] }) }) });
  await settle();
  assert.match(p.app.innerHTML, /id="inAssignee"/);
  assert.match(p.app.innerHTML, /员工丙/);
});

test("detail failure itself still shows the detail error", async () => {
  const p = page({ employees: empFail,
    detailRes: { code: 1, msg: "任务不存在", data: null } });
  await settle();
  assert.match(p.app.innerHTML, /任务不存在/);
});
