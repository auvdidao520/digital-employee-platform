import { parseTextAttachment } from "../../tools/dep-connector-poc/text-attachment.mjs";
import { requestVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { validDispatchAttemptKey } from "./vika-identifiers.js";

const rejectedStatuses = new Map([
  [400, "rejected"], [413, "rejected"],
  [401, "authorization-failed"], [403, "authorization-failed"],
  [409, "conflict"]
]);

// The current bridge forwards these fields as process arguments. Until that
// transport is structured, refuse inputs it could interpret as switches.
export function validVikaOrderText(value, limit) {
  return typeof value === "string" && value.length <= limit && value.trim().length > 0 &&
    !value.includes("\0") && value.isWellFormed() && !/^--[a-z][a-z-]*(?![\s\S])/i.test(value);
}

export function dispatchTitle(instruction) {
  if (!validVikaOrderText(instruction,6000)) return null;
  const title=instruction.trim().split(/\r?\n/,1)[0].slice(0,80).toWellFormed();
  return validVikaOrderText(title,200) ? title : null;
}

export function serializeVikaOrder({ key, title, text, attachment = null }) {
  if (!validDispatchAttemptKey(key) || !validVikaOrderText(title, 200) || !validVikaOrderText(text, 6000)) return null;
  if (attachment !== null && !parseTextAttachment(attachment)) return null;
  const body = JSON.stringify({ key, title, text, ...(attachment ? { attachment } : {}) });
  return Buffer.byteLength(body) <= 32_768 ? body : null;
}

// Caller supplies the originally authorized binding and stable attempt key.
// No automatic retry, alternate route or new key on an unconfirmed response.
export async function submitVikaWorkOrder(config, order, { timeoutMs = 6000 } = {}) {
  const { port, token, expectedBinding } = config;
  const { key, attachment } = order;
  validateVikaBridgeConfig({ port, token, expectedBinding });
  const body = serializeVikaOrder(order);
  if (body === null) return { state: "invalid-order" };

  const { status, value } = await requestVikaBridgeJson({ port, token }, attachment ? "/work-orders/text-attachment" : "/work-orders", {
    timeoutMs, maxBytes: 4096, expectedBinding, body, successStatus: 202
  });
  if (rejectedStatuses.has(status)) return { state: rejectedStatuses.get(status) };
  if (status !== 202 || value?.queued !== true || value.key !== key || value.binding !== expectedBinding ||
      (attachment && value.attachmentDigest !== parseTextAttachment(attachment)?.digest)) {
    return { state: "unconfirmed" };
  }
  return { state: "accepted", attemptKey: key, bridgeBinding: value.binding };
}
