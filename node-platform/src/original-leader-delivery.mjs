import { validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { dispatchTitle, submitVikaWorkOrder } from "./vika-submit-order.js";
import { readVikaRoundResult } from "./vika-work-order.js";

function matchesTarget(bridge, target) {
  return bridge?.role === "leader" && bridge.spaceId === target.spaceId &&
    bridge.memberId === target.memberId && bridge.generation === target.generation &&
    bridge.bindingKey === target.bindingKey;
}

// Queue persistence is not evidence that a digital leader read the attachment.
export function originalLeaderDelivery({ ledger, bridgeForLeader }) {
  return async function queueOriginalAttachment({ target, message, stillAuthorized }) {
    const selected = bridgeForLeader(target);
    if (!matchesTarget(selected, target) || !stillAuthorized()) {
      return { state: "leader-unavailable" };
    }
    const bridge = { port: selected.port, token: selected.token, expectedBinding: selected.expectedBinding };
    validateVikaBridgeConfig(bridge);
    const bound = { ...target, expectedBinding: bridge.expectedBinding, port: bridge.port };
    const reservation = ledger.reserve(bound, message);
    if (reservation.state === "request-conflict" || reservation.state === "leader-unavailable") return reservation;
    const requestId = message.requestId;
    if (reservation.state === "queued") return { state: "queued", requestId, key: reservation.key };
    const receipt = await submitVikaWorkOrder(bridge, {
      key: reservation.key,
      title: dispatchTitle(message.text),
      text: message.text,
      attachment: { name: message.attachment.name, content: message.attachment.bytes.toString("base64") }
    });
    const queued = receipt.state === "accepted" && ledger.markQueued(bound, requestId, reservation.key);
    if (!stillAuthorized()) return { state: "leader-unavailable" };
    const current = bridgeForLeader(target);
    if (!matchesTarget(current, target) || current.port !== bound.port ||
        current.expectedBinding !== bound.expectedBinding) return { state: "leader-unavailable" };
    if (receipt.state === "conflict") return { state: "request-conflict" };
    if (!queued) return { state: "receipt-unconfirmed" };
    return { state: "queued", requestId, key: reservation.key };
  };
}

export function originalLeaderResult({ ledger, bridgeForLeader }) {
  return async function lookup(target, requestId) {
    const bridge = bridgeForLeader(target);
    if (!bridge) return { state: "missing" };
    const attempt = ledger.find({ ...target, expectedBinding: bridge.expectedBinding, port: bridge.port }, requestId);
    if (!attempt) return { state: "missing" };
    if (attempt.state !== "queued") return { state: "unconfirmed" };

    const { state, summary, draft } = await readVikaRoundResult(bridge, attempt.key);
    if (["unavailable", "binding-mismatch", "authorization-failed"].includes(state)) {
      return { state: "receipt-unconfirmed" };
    }
    return state === "result" ? { state: "report", summary, draft } : { state: "queued", resultState: state };
  };
}
