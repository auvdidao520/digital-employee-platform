import { readVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { validBridgeBinding } from "./vika-identifiers.js";

const nativeStates = new Set(["queued", "running", "waiting", "done", "blocked", "dropped", "failed", "stopped"]);
const keyPattern = /^[1-9][0-9]{0,15}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;
const nativeIdPattern = /^t[1-9][0-9]{0,15}(?![\s\S])/;
const noResult = state => ({ state });
const roundStatesWithoutEvidence = new Set([
  "not-observed", "ambiguous", "handed-back", "in-progress", "ended-without-result", "awaiting-report"
]);
const isNativeId = value => typeof value === "string" && nativeIdPattern.test(value);
const isPositiveInteger = value => Number.isSafeInteger(value) && value > 0;
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Backend primitive only. Callers must load the config and attempt key
// from the same authorized binding generation, never from browser input.
async function readBoundAttempt(config, key, { route, acceptsPayload, timeoutMs }) {
  validateVikaBridgeConfig(config);
  if (typeof key !== "string" || !keyPattern.test(key)) throw new TypeError("无效的 Vika 派工编号");
  const { status, value } = await readVikaBridgeJson(config, route + encodeURIComponent(key), {
    expectedBinding: config.expectedBinding, timeoutMs, maxBytes: 512 * 1024
  });
  if (status === 401 || status === 403) return noResult("authorization-failed");
  if (status === 409) return noResult("binding-mismatch");
  if (status !== 200 || !validBridgeBinding(value?.binding) || value.key !== key ||
      !acceptsPayload(value)) return noResult("unavailable");
  if (value.binding !== config.expectedBinding) return noResult("binding-mismatch");
  return { state: "verified", value };
}

export async function readVikaWorkOrder(config, key, { timeoutMs = 2500 } = {}) {
  const response = await readBoundAttempt(config, key, {
    route: "/work-orders/", acceptsPayload: value => Array.isArray(value.orders), timeoutMs
  });
  if (response.state !== "verified") return response;
  const { value } = response;
  if (value.orders.length === 0) return noResult("not-observed");
  if (value.orders.length !== 1) return noResult("ambiguous");
  const order = value.orders[0];
  if (!isNativeId(order?.id) || !nativeStates.has(order.status) ||
      [order.summary, order.question, order.draft].some(field => field !== null && typeof field !== "string")) {
    return noResult("unavailable");
  }
  const { id, status: nativeStatus, summary, question, draft } = order;
  return { state: "observed", order: { id, status: nativeStatus, summary, question, draft } };
}

// A selected report is evidence about the matching attempt, not a user-facing
// delivery receipt. Never fall back to the aggregate work-order draft.
export async function readVikaRoundResult(config, key, { timeoutMs = 2500 } = {}) {
  const response = await readBoundAttempt(config, key, {
    route: "/work-order-results/", acceptsPayload: value => isObject(value.result), timeoutMs
  });
  if (response.state !== "verified") return response;
  const result = response.value.result;
  const state = result?.state;
  if (roundStatesWithoutEvidence.has(state)) return noResult(state);
  if ((state !== "result" && state !== "no-result") ||
      !isNativeId(result.taskId) || !isPositiveInteger(result.round) || !isPositiveInteger(result.reportId)) {
    return noResult("unavailable");
  }
  const { taskId, round, reportId } = result;
  if (state === "no-result") return { state, taskId, round, reportId };
  const { summary, draft } = result;
  if (typeof summary !== "string" || typeof draft !== "string" || (!summary.trim() && !draft.trim())) {
    return noResult("unavailable");
  }
  return { state, taskId, round, reportId, summary, draft };
}
