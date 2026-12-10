import { parseTextAttachment, textAttachmentMaxBytes } from "../../tools/dep-connector-poc/text-attachment.mjs";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { leaderGrantMatches } from "./leader-readonly.js";
import { positiveSafeInteger, validDispatchAttemptKey } from "./vika-identifiers.js";
import { dispatchTitle, validVikaOrderText } from "./vika-submit-order.js";

function decode(input) {
  if (!input || Object.keys(input).length !== 3 ||
      !["text", "requestId", "attachmentId"].every(field => Object.hasOwn(input, field)) ||
      typeof input.text !== "string" || input.text.length > 4000 ||
      !validVikaOrderText(input.text.trim(), 4000) || !dispatchTitle(input.text) || !validDispatchRequestId(input.requestId) ||
      !validDispatchRequestId(input.attachmentId)) return null;
  return { text: input.text.trim(), requestId: input.requestId, attachmentId: input.attachmentId };
}

// The upload store is an independent dependency. Treat unknown/foreign stored
// IDs identically; never use caller-supplied file bytes, path or destination.
export function originalLeaderAttachment({ store, uploads, targetForPrincipal, deliver, lookup }) {
  function targetFor(principal) {
    if (!positiveSafeInteger(principal?.accountId) || !positiveSafeInteger(principal.spaceId)) return null;
    const target = targetForPrincipal(principal);
    if (target?.accountId !== principal.accountId || target.spaceId !== principal.spaceId ||
        !leaderGrantMatches(store, target)) return null;
    return { ...target };
  }
  async function withTarget(principal, operation) {
    try {
      const target = targetFor(principal);
      const unavailable = { status: 403, code: "leader-unavailable" };
      if (!target) return unavailable;
      const stillAuthorized = () => {
        const current = targetFor(principal);
        return current?.memberId === target.memberId &&
          current.generation === target.generation && current.bindingKey === target.bindingKey;
      };
      const result = await operation(target, stillAuthorized);
      return stillAuthorized() ? result : unavailable;
    } catch {
      return { status: 502, code: "receipt-unconfirmed" };
    }
  }

  return {
    status(principal, requestId) {
      return withTarget(principal, async target => {
        const result = await lookup(target, requestId);
        if (result.state === "missing") return { status: 404, code: "request-not-found" };
        if (result.state === "receipt-unconfirmed") return { status: 502, code: result.state };
        return { status: 200, data: result };
      });
    },
    available(principal) {
      return Boolean(targetFor(principal));
    },
    submit(principal, input) {
      return withTarget(principal, async (target, stillAuthorized) => {
        const message = decode(input);
        if (!message) return { status: 400, code: "invalid-message" };
        const saved = uploads.read(principal, message.attachmentId);
        if (!saved) return { status: 404, code: "attachment-not-found" };
        const bytes = saved.content;
        const attachment = bytes instanceof Uint8Array && bytes.length <= textAttachmentMaxBytes &&
          parseTextAttachment({ name: saved.filename, content: Buffer.from(bytes).toString("base64") });
        if (!attachment) return { status: 422, code: "unsupported-leader-attachment" };

        const receipt = await deliver({ target, message: { ...message, attachment }, stillAuthorized });
        if (receipt?.state === "queued" && receipt.requestId === message.requestId &&
            validDispatchAttemptKey(receipt.key)) return { status: 202, data: { state: "queued" } };
        if (receipt?.state === "request-conflict") return { status: 409, code: "request-conflict" };
        if (receipt?.state === "leader-unavailable") return { status: 403, code: "leader-unavailable" };
        return { status: 502, code: "receipt-unconfirmed" };
      });
    }
  };
}
