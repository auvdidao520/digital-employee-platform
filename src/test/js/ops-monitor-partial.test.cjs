const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/ops-monitor.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

function page(data) {
  const sandbox = {
    mApp: {}, mDb: {}, mVika: {}, mTime: {}, runBody: {},
    esc: v => String(v), reveal() {}, document: {},
    fetch: async () => ({ json: async () => ({ code: 0, data }) })
  };
  runInNewContext(script, sandbox);
  return sandbox;
}
const base = { serverStatus: "运行中", checkTime: "2026-12-10 21:00:00", vikaSyncEnabled: false };

test("执行记录不可用时指标照常展示且不冒充无记录（Issue #345）", async () => {
  const s = page({ ...base, dbStatus: "异常：db down", jobRuns: [], jobRunsAvailable: false });
  await settle();
  assert.equal(s.mApp.textContent, "运行中");
  assert.equal(s.mDb.textContent, "异常：db down");
  assert.ok(s.runBody.innerHTML.includes("执行记录不可用"), s.runBody.innerHTML);
  assert.ok(!s.runBody.innerHTML.includes("暂无执行记录"), s.runBody.innerHTML);
});

test("数据库正常且确无记录时仍显示暂无执行记录（Issue #345）", async () => {
  const s = page({ ...base, dbStatus: "连通", jobRuns: [], jobRunsAvailable: true });
  await settle();
  assert.equal(s.mDb.textContent, "连通");
  assert.ok(s.runBody.innerHTML.includes("暂无执行记录"), s.runBody.innerHTML);
});

test("有实际历史时照常渲染（Issue #345）", async () => {
  const s = page({ ...base, dbStatus: "连通", jobRunsAvailable: true,
    jobRuns: [{ jobName: "每日同步", result: "成功", summary: "ok", runTime: "2026-12-10 20:00:00" }] });
  await settle();
  assert.ok(s.runBody.innerHTML.includes("每日同步"), s.runBody.innerHTML);
});
