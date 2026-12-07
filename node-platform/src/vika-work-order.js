import { readVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { validBridgeBinding } from "./vika-identifiers.js";

const nativeStates = new Set(["queued", "running", "waiting", "done", "blocked", "dropped", "failed", "stopped"]);
const keyPattern = /^[1-9][0-9]{0,15}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;
const nativeIdPattern = /^t[1-9][0-9]{0,15}(?![\s\S])/;
const noResult = state => ({ state });

// Backend primitive only. Callers must load the config and attempt key
// from the same authorized binding generation, never from browser input.
export async function readVikaWorkOrder(config, key, { timeoutMs = 2500 } = {}) {
  validateVikaBridgeConfig(config);
  if (typeof key !== "string" || !keyPattern.test(key)) throw new TypeError("无效的 Vika 派工编号");
  const { status, value } = await readVikaBridgeJson(config, "/work-orders/" + encodeURIComponent(key), {
    expectedBinding: config.expectedBinding, timeoutMs, maxBytes: 512 * 1024
  });
  if (status === 401 || status === 403) return noResult("authorization-failed");
  if (status === 409) return noResult("binding-mismatch");
  if (status === 503) return noResult("not-ready");
  if (status !== 200 || !validBridgeBinding(value?.binding) || value.key !== key ||
      !Array.isArray(value.orders)) return noResult("unavailable");
  if (value.binding !== config.expectedBinding) return noResult("binding-mismatch");
  if (value.orders.length === 0) return noResult("not-observed");
  if (value.orders.length !== 1) return noResult("ambiguous");
  const order = value.orders[0];
  if (typeof order?.id !== "string" || !nativeIdPattern.test(order.id) || !nativeStates.has(order.status) ||
      [order.summary, order.question, order.draft].some(field => field !== null && typeof field !== "string")) {
    return noResult("unavailable");
  }
  const { id, status: nativeStatus, summary, question, draft } = order;
  return { state: "observed", order: { id, status: nativeStatus, summary, question, draft } };
}
