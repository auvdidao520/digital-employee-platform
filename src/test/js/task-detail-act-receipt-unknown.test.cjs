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

// 受控页面：innerHTML 重建会重置输入框（模拟真实 DOM），只有脚本回填的草稿能活下来。
function page({ onStatus, confirmAnswer = false, failReload = false }) {
  const alerts = [], confirms = [], toasts = [], requests = [];
  const elements = { inBiz: { value: "" }, inComment: { value: "" }, inStep: { value: "" } };
  let status = "待审核", taskGets = 0;
  const app = { _html: "",
    set innerHTML(v) { this._html = v; for (const el of Object.values(elements)) el.value = ""; },
    get innerHTML() { return this._html; } };
  const sandbox = {
    app, document: { getElementById: id => elements[id] || null },
    esc: x => String(x ?? ""), animateBars() {},
    alert: m => alerts.push(String(m)),
    confirm: m => { confirms.push(String(m)); return confirmAnswer; },
    toast: m => toasts.push(String(m)),
    fetch: async (path, init = {}) => {
      const url = path.replace(/^\/dep/, "");
      requests.push([url, init.method || "GET", init.body ? JSON.parse(init.body) : null]);
      if (url === "/api/tasks/7" && !init.method) {
        taskGets++;
        if (failReload && taskGets > 1) throw new TypeError("fetch failed");
        return { json: async () => ({ code: 0, data: {
          task: { title: "待审核工单", status, content: "c", priority: "中" },
          steps: [], comments: [], subtasks: [], performance: null, agentContext: null } }) };
      }
      if (url === "/api/employees") return { json: async () => ({ code: 0, data: [] }) };
      if (url === "/api/tasks/7/status") return onStatus(() => { status = "已完成"; });
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return { alerts, confirms, toasts, requests, elements, app, sandbox,
    taskGets: () => taskGets };
}

test("审核回执前连接中断：提示审核结果未确认、保留业务分、不自动重读（#426）", async () => {
  const p = page({ onStatus: async () => { throw new TypeError("fetch failed"); } });
  await settle();
  p.elements.inBiz.value = "91";
  p.sandbox.approveWithBusinessScore();
  await settle(); await settle();
  assert.equal(p.confirms.length, 1);
  assert.match(p.confirms[0], /审核结果未确认/);
  assert.match(p.confirms[0], /可能已处理/);
  assert.match(p.confirms[0], /读取最新状态/);
  assert.doesNotMatch(p.confirms[0], /已结算|审核失败/);
  assert.equal(p.elements.inBiz.value, "91"); // 输入保留，可核对后再决定
  assert.equal(p.taskGets(), 1); // 未确认时不擅自刷新页面
  assert.deepEqual(p.toasts, []);
});

test("审核结果未确认时选择核对：读取最新状态（#426）", async () => {
  const p = page({ confirmAnswer: true,
    onStatus: async markDone => { markDone(); throw new TypeError("fetch failed"); } });
  await settle();
  p.elements.inBiz.value = "91";
  p.sandbox.approveWithBusinessScore();
  await settle(); await settle();
  assert.match(p.confirms[0], /审核结果未确认/);
  assert.equal(p.taskGets(), 2);
  assert.match(p.app.innerHTML, /已完成/);
});

test("核对最新状态时连接仍中断：保留当前页面与输入（#426）", async () => {
  const p = page({ confirmAnswer: true, failReload: true,
    onStatus: async () => { throw new TypeError("fetch failed"); } });
  await settle();
  p.elements.inBiz.value = "91";
  p.sandbox.approveWithBusinessScore();
  await settle(); await settle(); await settle();
  assert.match(p.confirms[0], /审核结果未确认/);
  assert.equal(p.alerts.length, 1);
  assert.match(p.alerts[0], /最新状态读取失败/);
  assert.match(p.app.innerHTML, /待审核工单/); // 页面未被失败提示整页替换
  assert.equal(p.elements.inBiz.value, "91");
});

test("完整业务拒绝仍展示具体原因，不误报未确认（#426）", async () => {
  const p = page({ onStatus: async () => ({ json: async () => ({ code: 1, msg: "工单状态已变化" }) }) });
  await settle();
  p.elements.inBiz.value = "91";
  p.sandbox.approveWithBusinessScore();
  await settle(); await settle();
  assert.deepEqual(p.alerts, ["工单状态已变化"]);
  assert.deepEqual(p.confirms, []);
  assert.equal(p.elements.inBiz.value, "91");
  assert.equal(p.taskGets(), 1);
});

test("回执无法解析同样按结果未确认处理，共用 act 入口一致（#426）", async () => {
  const p = page({ onStatus: async () => ({ json: async () => { throw new SyntaxError("bad json"); } }) });
  await settle();
  p.sandbox.act("接单");
  await settle(); await settle();
  assert.equal(p.confirms.length, 1);
  assert.match(p.confirms[0], /接单结果未确认/);
});

test("成功回执保持原行为：toast 并刷新（#426）", async () => {
  const p = page({ onStatus: async markDone => { markDone();
    return { json: async () => ({ code: 0, data: {} }) }; } });
  await settle();
  p.elements.inBiz.value = "91";
  p.sandbox.approveWithBusinessScore();
  await settle(); await settle();
  assert.deepEqual(p.toasts, ["已审核通过"]);
  assert.deepEqual(p.confirms, []);
  assert.equal(p.taskGets(), 2);
  assert.match(p.app.innerHTML, /已完成/);
});
