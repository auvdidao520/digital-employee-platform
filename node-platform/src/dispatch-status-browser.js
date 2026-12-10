import { dispatchStatusBatchSize, dispatchStatusText } from "./dispatch-state.js";

const nodes = [...document.querySelectorAll("[data-dispatch-status]")];
const notice = document.getElementById("dispatch-status-notice");
const byAnchor = new Map();
for (const node of nodes) {
  const anchor = node.dataset.dispatchStatus;
  if (!byAnchor.has(anchor)) byAnchor.set(anchor, []);
  byAnchor.get(anchor).push(node);
}
const anchors = [...byAnchor.keys()];
let next = 0;
let timer;
let active;
let closed = false;
let expired = false;
const eligible = () => !closed && !expired && !document.hidden && navigator.onLine && anchors.length;
const showNotice = message => { if (notice && notice.textContent !== message) notice.textContent = message; };

function stopWaiting() {
  clearTimeout(timer);
  timer = undefined;
  active?.abort();
}

async function refresh() {
  if (!eligible() || active) return;
  const controller = new AbortController();
  active = controller;
  const selected = anchors.slice(next, next + dispatchStatusBatchSize);
  const advance = () => { next = next + selected.length >= anchors.length ? 0 : next + selected.length; };
  const query = new URLSearchParams(selected.map(anchor => ["anchor", anchor]));
  try {
    const response = await fetch("/api/dispatch-status?" + query, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      headers: { Accept: "application/json" },
      redirect: "error",
      cache: "no-store"
    });
    if (!eligible() || controller.signal.aborted) return;
    if (response.status === 401) {
      expired = true;
      showNotice("登录已失效。重新登录后可继续刷新状态。");
      return;
    }
    if (!response.ok) throw new Error("status request failed");
    const { statuses } = await response.json();
    if (!eligible() || controller.signal.aborted) return;
    for (const anchor of selected) {
      const state = Object.hasOwn(statuses, anchor) ? statuses[anchor] : null;
      if (state !== "unconfirmed" && state !== "accepted" && state !== "reported") continue;
      for (const node of byAnchor.get(anchor)) {
        const value = dispatchStatusText(state, node.dataset.dispatchStatusKind);
        if (node.textContent !== value) node.textContent = value;
      }
    }
    showNotice("");
    advance();
  } catch {
    // 失败批保留上次确认的状态，游标仍推进：后续批次照常轮询，
    // 失败批等轮转回来再重试。被中止（离线/隐藏）则不推进，恢复后重试同一批。
    if (!controller.signal.aborted) {
      advance();
      showNotice("暂时无法刷新。页面保留上次确认的状态。");
    }
  } finally {
    if (active === controller) active = undefined;
    if (eligible()) timer = setTimeout(refresh, 8000);
  }
}

function reset() {
  stopWaiting();
  if (!navigator.onLine) showNotice("网络已断开。页面保留上次确认的状态。");
  if (eligible() && !active) void refresh();
}
document.addEventListener("visibilitychange", reset);
window.addEventListener("online", reset);
window.addEventListener("offline", reset);
window.addEventListener("pagehide", () => { closed = true; stopWaiting(); });
window.addEventListener("pageshow", event => { if (event.persisted) { closed = false; reset(); } });
if (eligible()) timer = setTimeout(refresh, 8000);
