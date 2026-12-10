const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/dashboard.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start)).replaceAll("${ctx}", "/dep");
const settle = () => new Promise(resolve => setImmediate(resolve));
const pending = () => { let send; return { promise: new Promise(r => { send = r; }), send }; };
const ok = data => ({ json: async () => ({ code: 0, data }) });

// 服务端 createTime 是北京时间字符串；趋势分桶按北京时间日期，测试数据用今天的北京时间日期。
const bj = new Date(Date.now() + 8 * 3600 * 1000);
const today = bj.getUTCFullYear() + "-" + String(bj.getUTCMonth() + 1).padStart(2, "0")
  + "-" + String(bj.getUTCDate()).padStart(2, "0");
const task = (id, title) => ({ id, title, status: "待派发", employeeName: "甲", score: null,
  createTime: today + " 10:00:00", finishTime: null, submitTime: null });
const summary = taskCount => ({ employeeCount: 1, taskCount, finishRate: 0, avgScore: null,
  statusDist: [{ status: "待派发", count: taskCount }],
  recentTasks: taskCount > 1 ? [task(2, "新工单"), task(1, "旧工单")] : [task(1, "旧工单")] });

function page() {
  const calls = { summary: [], tasks: [] };
  const counts = new Map(), charts = new Map();
  const els = { feedList: { innerHTML: "" }, updNote: { textContent: "" },
    cEmp: {}, cTask: {}, cRate: {}, cScore: {}, recentBody: { innerHTML: "" } };
  const sandbox = {
    ...els,
    document: { getElementById: id => id === "skelStatus" ? null : { id } },
    countUp: (el, value) => counts.set(el, value),
    safeChart: (el, option) => charts.set(el.id, option),
    reveal() {}, setInterval() {},
    fetch: path => {
      const p = pending();
      calls[path.endsWith("/api/tasks") ? "tasks" : "summary"].push(p);
      return p.promise;
    }
  };
  runInNewContext(script, sandbox);
  return { sandbox, calls, counts, charts, els };
}

test("较早一轮刷新晚到不覆盖新结果（Issue #396）", async () => {
  const p = page();              // 第一轮刷新（脚本加载时触发）
  p.sandbox.loadDash();          // 第二轮刷新
  // 后一轮先返回：两条同日工单
  p.calls.summary[1].send(ok(summary(2)));
  p.calls.tasks[1].send(ok([task(2, "新工单"), task(1, "旧工单")]));
  await settle();
  assert.equal(p.counts.get(p.els.cTask), 2);
  assert.match(p.els.feedList.innerHTML, /新工单/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 2);
  // 较早一轮晚到：只有一条旧工单，不应使界面回退
  p.calls.summary[0].send(ok(summary(1)));
  p.calls.tasks[0].send(ok([task(1, "旧工单")]));
  await settle();
  assert.equal(p.counts.get(p.els.cTask), 2);
  assert.match(p.els.feedList.innerHTML, /新工单/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 2);
});

test("单轮刷新正常渲染（Issue #396）", async () => {
  const p = page();
  p.calls.summary[0].send(ok(summary(1)));
  p.calls.tasks[0].send(ok([task(1, "旧工单")]));
  await settle();
  assert.equal(p.counts.get(p.els.cTask), 1);
  assert.match(p.els.feedList.innerHTML, /旧工单/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 1);
});
