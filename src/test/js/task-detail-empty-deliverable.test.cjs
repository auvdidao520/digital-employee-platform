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

// 空产出物普通工单详情（Issue #427）：状态与绩效已结算，产出正文为空
function page({ status, deliverable, performance = null }) {
  const app = { innerHTML: "" };
  const detail = { code: 0, data: {
    task: { title: "空产出工单", status, content: "任务正文", priority: "中", deliverable },
    steps: [], comments: [], subtasks: [], performance, agentContext: null } };
  const sandbox = {
    app, document: { getElementById: () => null },
    esc: x => String(x ?? ""), alert() {}, toast() {}, animateBars() {},
    fetch: async path => {
      const url = path.replace(/^\/dep/, "");
      if (url === "/api/tasks/7") return { json: async () => detail };
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return app;
}

const settled = { qualityScore: 90, efficiencyScore: 90, businessScore: 85,
  complianceScore: 100, costScore: 100, totalScore: 93 };

for (const deliverable of [null, "", "   "]) {
  test(`已完成且产出物为空（${JSON.stringify(deliverable)}）显示未记录而非尚未提交（Issue #427）`, async () => {
    const app = page({ status: "已完成", deliverable, performance: settled });
    await settle();
    assert.match(app.innerHTML, /已完成/);
    assert.match(app.innerHTML, /本单绩效/);
    assert.match(app.innerHTML, /本次验收未记录产出物/);
    assert.doesNotMatch(app.innerHTML, /尚未提交/);
  });
}

test("待审核且产出物为空显示本次提交未记录产出物（Issue #427）", async () => {
  const app = page({ status: "待审核", deliverable: null });
  await settle();
  assert.match(app.innerHTML, /本次提交未记录产出物/);
  assert.doesNotMatch(app.innerHTML, /尚未提交/);
});

test("执行中尚未提交时仍显示尚未提交（Issue #427）", async () => {
  const app = page({ status: "执行中", deliverable: null });
  await settle();
  assert.match(app.innerHTML, /尚未提交/);
  assert.doesNotMatch(app.innerHTML, /未记录产出物/);
});

test("已完成且有产出正文时原样显示正文（Issue #427）", async () => {
  const app = page({ status: "已完成", deliverable: "最终成果", performance: settled });
  await settle();
  assert.match(app.innerHTML, /最终成果/);
  assert.doesNotMatch(app.innerHTML, /未记录产出物|尚未提交/);
});
