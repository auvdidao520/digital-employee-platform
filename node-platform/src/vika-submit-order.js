import { requestVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { validDispatchAttemptKey } from "./vika-identifiers.js";

const rejectedStatuses = new Map([
  [400, "rejected"], [413, "rejected"],
  [401, "authorization-failed"], [403, "authorization-failed"],
  [409, "conflict"], [503, "not-ready"]
]);

// The current bridge forwards these fields as process arguments. Until that
// transport is structured, refuse inputs it could interpret as switches.
function validOrderText(value, limit) {
  return typeof value === "string" && value.length <= limit && value.trim().length > 0 &&
    !value.includes("\0") && value.isWellFormed() && !/^--[a-z][a-z-]*(?![\s\S])/i.test(value);
}

// Caller supplies the originally authorized binding and stable attempt key.
// No automatic retry, alternate route or new key on an unconfirmed response.
export async function submitVikaWorkOrder(config, { key, title, text }, { timeoutMs = 6000 } = {}) {
  const { port, token, expectedBinding } = config;
  validateVikaBridgeConfig({ port, token, expectedBinding });
  if (!validDispatchAttemptKey(key) || !validOrderText(title, 200) || !validOrderText(text, 6000)) {
    return { state: "invalid-order" };
  }
  const body = JSON.stringify({ key, title, text });
  if (Buffer.byteLength(body) > 32_768) return { state: "invalid-order" };

  const { status, value } = await requestVikaBridgeJson({ port, token }, "/work-orders", {
    timeoutMs, maxBytes: 4096, expectedBinding, body, successStatus: 202
  });
  if (rejectedStatuses.has(status)) return { state: rejectedStatuses.get(status) };
  if (status !== 202 || value?.queued !== true || value.key !== key || value.binding !== expectedBinding) {
    return { state: "unconfirmed" };
  }
  return { state: "accepted", attemptKey: key, bridgeBinding: value.binding };
}
