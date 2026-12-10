import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { dispatchStatusBatchSize, dispatchStatusText } from "../src/dispatch-state.js";

const source = readFileSync(new URL("../src/dispatch-status-browser.js", import.meta.url), "utf8")
  .replace(/^import .*$/m, "");
assert.ok(!source.includes("import "), "browser script import stripped for vm harness");
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)); };

function page(fetchImpl, count = 51) {
  const nodes = Array.from({ length: count }, (_, i) => ({
    dataset: { dispatchStatus: "anchor-" + i }, textContent: "接收未确认"
  }));
  const notice = { textContent: "" };
  const listeners = new Map();
  const on = (target, type, fn) => listeners.set(target + ":" + type, fn);
  const timers = new Map();
  let timerId = 0;
  const requests = [];
  const sandbox = {
    dispatchStatusBatchSize, dispatchStatusText,
    document: {
      hidden: false,
      querySelectorAll: () => nodes,
      getElementById: id => id === "dispatch-status-notice" ? notice : null,
      addEventListener: (type, fn) => on("document", type, fn)
    },
    window: { addEventListener: (type, fn) => on("window", type, fn) },
    navigator: { onLine: true },
    fetch: (url, options) => {
      const anchors = new URLSearchParams(url.split("?")[1]).getAll("anchor");
      requests.push(anchors);
      return fetchImpl(anchors, options, requests.length);
    },
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
    AbortController, AbortSignal, URLSearchParams
  };
  runInNewContext(source, sandbox);
  async function tick() {
    const [id, timer] = [...timers.entries()][0] ?? [];
    if (!timer) return false;
    timers.delete(id);
    timer.fn();
    await settle();
    return true;
  }
  return { nodes, notice, requests, timers, tick,
    fire: (target, type, event = {}) => listeners.get(target + ":" + type)?.(event),
    navigator: sandbox.navigator };
}

const failed = async () => ({ status: 503, ok: false, json: async () => ({}) });
const reported = async anchors => ({ status: 200, ok: true,
  json: async () => ({ statuses: Object.fromEntries(anchors.map(a => [a, "reported"])) }) });

test("第一批状态刷新持续失败时，后面的工单仍获得轮询机会（Issue #417）", async () => {
  const p = page(anchors => anchors.includes("anchor-0") ? failed() : reported(anchors));
  for (let i = 0; i < 4; i++) assert.ok(await p.tick(), "poll timer scheduled");
  assert.deepEqual(p.requests.map(r => r.length), [50, 1, 50, 1]);
  assert.equal(p.nodes[50].textContent, "平台已记录报告");
  assert.equal(p.nodes[0].textContent, "接收未确认", "失败批保留之前确认的状态");
});

test("登录失效时停止轮询，不再请求后续批次（Issue #417）", async () => {
  const p = page(async () => ({ status: 401, ok: false, json: async () => ({}) }));
  assert.ok(await p.tick());
  assert.equal(p.requests.length, 1);
  assert.equal(p.timers.size, 0, "401 后不再排定时刷新");
  assert.match(p.notice.textContent, /登录已失效/);
  assert.equal(await p.tick(), false);
  assert.equal(p.requests.length, 1);
});

test("离线中止在途请求不跳过当前批，恢复后重试同一批（Issue #417）", async () => {
  const p = page((anchors, options, call) => {
    if (call > 1) return anchors.includes("anchor-0") ? failed() : reported(anchors);
    return new Promise((_, reject) =>
      options.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  });
  const first = p.tick();
  await settle();
  p.navigator.onLine = false;
  p.fire("window", "offline");
  await first;
  await settle();
  p.navigator.onLine = true;
  p.fire("window", "online");
  await settle();
  assert.deepEqual(p.requests.map(r => r.length), [50, 50], "中止的批次恢复后重试");
  assert.ok(await p.tick());
  assert.deepEqual(p.requests.map(r => r.length), [50, 50, 1], "重试失败后轮到下一批");
  assert.equal(p.nodes[50].textContent, "平台已记录报告");
});
