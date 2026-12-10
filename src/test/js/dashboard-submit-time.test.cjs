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

test("待审核动态用实际提交时间而非创建时间（Issue #275）", async () => {
  const p = page();
  await settle();
  p.sandbox.renderFeed([{ title: "迟交工单", status: "待审核",
    createTime: "2026-12-04 09:00", submitTime: "2026-12-10 10:00", finishTime: null, score: null }]);
  assert.ok(p.feedList.innerHTML.includes("2026-12-10 10:00"));
  assert.ok(p.feedList.innerHTML.includes("已提交待审核 · 迟交工单"));
  // 创建事件仍在，但待审核事件不得再挂创建时间：创建时间只应出现一次
  assert.equal(p.feedList.innerHTML.split("2026-12-04 09:00").length - 1, 1);
});

test("无真实提交时间的旧数据不冒充提交动态（Issue #275）", async () => {
  const p = page();
  await settle();
  p.sandbox.renderFeed([{ title: "旧工单", status: "待审核",
    createTime: "2026-12-04 09:00", submitTime: null, finishTime: null, score: null }]);
  assert.ok(!p.feedList.innerHTML.includes("已提交待审核"));
});
