const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

function source(view, start, end) {
  const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views", view), "utf8");
  assert.ok(jsp.includes(start) && jsp.includes(end));
  return jsp.slice(jsp.indexOf(start), jsp.indexOf(end));
}

function list(responses, initial = []) {
  const timers = new Set(), renders = [], scrolls = [], delays = [];
  const notice = { hidden: true };
  const context = {
    CTX: "/dep", nativeWorkNotice: notice, nativeOrders: initial, nativeLoad: 0,
    nativeTimer: null, scrolledToOrder: false, location: { hash: "#native-order-t2" },
    fetch: async () => responses.shift(),
    renderNative() { renders.push(context.nativeOrders.map(order => order.id)); },
    document: { getElementById: id => context.nativeOrders.some(order => "native-order-" + order.id === id)
      ? { scrollIntoView: () => scrolls.push(id) } : null },
    clearTimeout: timer => timers.delete(timer),
    setTimeout: (fn, delay) => { delays.push(delay); timers.add(fn); return fn; }
  };
  runInNewContext(source("tasks.jsp", "async function loadNative()", "function load()"), context);
  return { context, timers, renders, scrolls, notice, delays };
}

test("native work orders recover automatically after a temporary 503, preserving the link target", async () => {
  const { context, timers, renders, scrolls, notice, delays } = list([
    { ok: false, status: 503 },
    { ok: true, status: 200, json: async () => ({ code: 0, data: [{ nativeWorkOrders: [{ id: "t2" }] }] }) }
  ], [{ id: "t1", active: true }]);
  await context.loadNative();
  assert.equal(notice.hidden, false);
  assert.deepEqual(context.nativeOrders.map(o => o.id), ["t1"]);
  assert.equal(timers.size, 1);
  await Array.from(timers)[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(renders)), [["t2"]]);
  assert.deepEqual(scrolls, ["native-order-t2"]);
  assert.equal(notice.hidden, true);
  assert.equal(timers.size, 1);
  assert.deepEqual(delays, [8000, 30000]);
});

test("revoked access clears native work orders and does not keep polling", async () => {
  const { context, timers, renders, notice } = list([{ ok: false, status: 403 }], [{ id: "t2" }]);
  await context.loadNative();
  assert.deepEqual(JSON.parse(JSON.stringify(renders)), [[]]);
  assert.equal(notice.hidden, false);
  assert.equal(timers.size, 0);
});

test("refreshing a changed native card restores focus to the same work-order link", () => {
  const id = "native-order-t2";
  const native = { id };
  const focus = { matches: selector => selector === ".chat-order a.link",
    closest: selector => selector === ".chat-order[id]" ? native : null,
    classList: { contains: () => false } };
  let restored;
  runInNewContext(source("chat.jsp", "    if (renderedHistory !== markup)", '    document.getElementById("composer").style.display = "block";'), {
    renderedHistory: "正在执行", markup: "已完成",
    document: { activeElement: focus, getElementById: found => found === id ? {
      querySelector: selector => selector === "a.link" ? { focus: opts => { restored = opts.preventScroll; } } : null
    } : null },
    flow: { querySelectorAll: () => [] },
    icons() {}
  });
  assert.equal(restored, true);
});

async function renderTaskDetail(task) {
  const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/task-detail.jsp"), "utf8");
  const start = jsp.indexOf("const CTX");
  const script = jsp.slice(start, jsp.indexOf("</script>", start))
    .replaceAll("${ctx}", "/dep").replaceAll("${taskId}", "7").replaceAll("\\${", "${");
  const app = { innerHTML: "" };
  const data = { task: { title: "工单", content: "", priority: "中", ...task },
    steps: [], comments: [], subtasks: [] };
  runInNewContext(script, {
    app, esc: x => String(x ?? ""), animateBars() {}, toast() {}, alert() {},
    document: { getElementById: () => null },
    fetch: async url => ({ json: async () => ({ code: 0,
      data: url.endsWith("/api/employees") ? [] : data }) })
  });
  await new Promise(resolve => setImmediate(resolve));
  return app.innerHTML;
}

test("native statuses outside the legacy five stages render no legacy progress bar", async () => {
  for (const [status, nativeStage] of [["待核对", "reconciliation-required"],
      ["已停止", "stopped"], ["待答复", "awaiting-reply"], ["执行中", "running"]]) {
    const html = await renderTaskDetail({ status, nativeStage });
    assert.ok(html.includes(status), status + " label should still show");
    assert.ok(!html.includes("progress-wrap"), status + " should not render legacy progress");
    assert.ok(!html.includes('data-bar="-'), status + " should not render a negative bar");
  }
});

test("legacy five-stage tasks keep their progress bar percentages", async () => {
  const stages = ["待派发", "待接单", "执行中", "待审核", "已完成"];
  for (const [i, status] of stages.entries()) {
    const html = await renderTaskDetail({ status });
    assert.ok(html.includes("progress-wrap"), status);
    assert.ok(html.includes(`data-bar="${i * 25}"`), status + " bar");
  }
  const unknown = await renderTaskDetail({ status: "已停止" });
  assert.ok(!unknown.includes("progress-wrap"));
  assert.ok(!unknown.includes('data-bar="-'));
});
