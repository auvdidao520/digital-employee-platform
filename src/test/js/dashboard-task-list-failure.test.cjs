const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/dashboard.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start)).replaceAll("${ctx}", "/dep");
const settle = () => new Promise(resolve => setImmediate(resolve));
const pending = () => { let send, fail; return { promise: new Promise((r, j) => { send = r; fail = j; }), send, fail }; };
const ok = data => ({ json: async () => ({ code: 0, data }) });
const bizFail = () => ({ json: async () => ({ code: 500, msg: "读取失败", data: null }) });

// 服务端 createTime 是北京时间字符串；趋势分桶按北京时间日期，测试数据用今天的北京时间日期。
const bj = new Date(Date.now() + 8 * 3600 * 1000);
const today = bj.getUTCFullYear() + "-" + String(bj.getUTCMonth() + 1).padStart(2, "0")
  + "-" + String(bj.getUTCDate()).padStart(2, "0");
const task = (id, title) => ({ id, title, status: "待派发", employeeName: "甲", score: null,
  createTime: today + " 10:00:00", finishTime: null, submitTime: null });
const summary = taskCount => ({ employeeCount: 1, taskCount, finishRate: 0, avgScore: null,
  statusDist: [{ status: "待派发", count: taskCount }],
  recentTasks: [task(2, "新工单"), task(1, "旧工单")].slice(0, taskCount) });

function page() {
  const calls = { summary: [], tasks: [] };
  const charts = new Map(), toasts = [];
  const els = { feedList: { innerHTML: "" }, updNote: { textContent: "" },
    cEmp: {}, cTask: {}, cRate: {}, cScore: {}, recentBody: { innerHTML: "" } };
  const sandbox = {
    ...els,
    document: { getElementById: id => id === "skelStatus" ? null : { id } },
    countUp() {},
    safeChart: (el, option) => charts.set(el.id, option),
    toast: msg => toasts.push(msg),
    reveal() {}, setInterval() {},
    fetch: path => {
      const p = pending();
      calls[path.endsWith("/api/tasks") ? "tasks" : "summary"].push(p);
      return p.promise;
    }
  };
  runInNewContext(script, sandbox);
  return { sandbox, calls, charts, toasts, els };
}

test("任务列表业务失败保留上次动态与趋势并提示（Issue #432）", async () => {
  const p = page();
  p.calls.summary[0].send(ok(summary(2)));
  p.calls.tasks[0].send(ok([task(2, "新工单"), task(1, "旧工单")]));
  await settle();
  assert.match(p.els.feedList.innerHTML, /新工单/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 2);

  // 下一轮：摘要仍为 2 条，仅任务列表结构化失败
  p.sandbox.loadDash();
  p.calls.summary[1].send(ok(summary(2)));
  p.calls.tasks[1].send(bizFail());
  await settle();
  assert.match(p.els.feedList.innerHTML, /新工单/);
  assert.doesNotMatch(p.els.feedList.innerHTML, /暂无动态/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 2);
  assert.equal(p.toasts.length, 1);
  assert.match(p.toasts[0], /暂不可刷新/);
});

test("任务列表网络失败同样保留上次结果（Issue #432）", async () => {
  const p = page();
  p.calls.summary[0].send(ok(summary(1)));
  p.calls.tasks[0].send(ok([task(1, "旧工单")]));
  await settle();
  p.sandbox.loadDash();
  p.calls.summary[1].send(ok(summary(1)));
  p.calls.tasks[1].fail(new Error("network down"));
  await settle();
  assert.match(p.els.feedList.innerHTML, /旧工单/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 1);
  assert.equal(p.toasts.length, 1);
});

test("首次加载任务列表失败显示未知而非 0（Issue #432）", async () => {
  const p = page();
  p.calls.summary[0].send(ok(summary(2)));
  p.calls.tasks[0].send(bizFail());
  await settle();
  assert.match(p.els.feedList.innerHTML, /读取失败/);
  assert.doesNotMatch(p.els.feedList.innerHTML, /暂无动态/);
  assert.deepEqual([...p.charts.get("chartTrend7").series[0].data],
    [null, null, null, null, null, null, null]);
});

test("接口确认空列表才显示 0 与暂无动态（Issue #432）", async () => {
  const p = page();
  p.calls.summary[0].send(ok(summary(0)));
  p.calls.tasks[0].send(ok([]));
  await settle();
  assert.match(p.els.feedList.innerHTML, /暂无动态/);
  assert.equal(p.charts.get("chartTrend7").series[0].data[6], 0);
  assert.equal(p.toasts.length, 0);
});
