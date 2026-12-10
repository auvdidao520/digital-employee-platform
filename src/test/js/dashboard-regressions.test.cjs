const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/dashboard.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start)).replaceAll("${ctx}", "/dep");
const settle = () => new Promise(resolve => setImmediate(resolve));

function page() {
  const feedList = { innerHTML: "" };
  const sandbox = {
    feedList,
    updNote: { textContent: "" },
    cEmp: {}, cTask: {}, cRate: {}, cScore: {}, recentBody: { innerHTML: "" },
    document: { getElementById: () => null },
    countUp() {}, safeChart() {}, reveal() {}, setInterval() {},
    fetch: async path => ({ json: async () => ({ code: 0, data: path.endsWith("/api/tasks") ? [] : {
      employeeCount: 0, taskCount: 0, finishRate: 0, avgScore: 0, statusDist: [], recentTasks: []
    } }) })
  };
  runInNewContext(script, sandbox);
  return { feedList, sandbox };
}

test("原生工单只验收未结算时动态不显示已结算（Issue #268）", async () => {
  const p = page();
  await settle();
  p.sandbox.renderFeed([{ title: "原生工单", status: "已完成",
    createTime: "2026-12-04 09:00:00", finishTime: "2026-12-10 10:00:00", score: null }]);
  assert.ok(p.feedList.innerHTML.includes("审核通过（绩效待结算）· 原生工单"));
  assert.ok(!p.feedList.innerHTML.includes("审核通过并结算"));
});

test("旧版已结算工单仍显示结算与综合分（Issue #268）", async () => {
  const p = page();
  await settle();
  p.sandbox.renderFeed([{ title: "旧版工单", status: "已完成",
    createTime: "2026-12-04 09:00:00", finishTime: "2026-12-10 10:00:00", score: 92 }]);
  assert.ok(p.feedList.innerHTML.includes("审核通过并结算 · 旧版工单 · 综合 92"));
});
