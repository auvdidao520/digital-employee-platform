import { parseTextAttachment } from "../../tools/dep-connector-poc/text-attachment.mjs";
import { dispatchAnchor } from "./dispatch-results.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { positiveSafeInteger } from "./vika-identifiers.js";
import { submitVikaWorkOrder, validVikaOrderText } from "./vika-submit-order.js";

export function conversationDispatch(store, approvals) {
  const inFlight = new Map();
  const matches = (approval, binding) => approval.memberId === binding.memberId &&
    approval.bindingKey === binding.bindingKey && approval.generation === binding.generation;
  const targets = spaceId => approvals.filter(approval => approval.spaceId === spaceId);

  async function deliver(spaceId, approval, intent, anchor, attachment) {
    const reply = await submitVikaWorkOrder(approval, {
      key: intent.attemptKey, title: intent.title, text: intent.instruction, attachment
    });
    if (reply.state !== "accepted") return { state: reply.state, anchor };
    const saved = store.recordDispatchAcceptance(spaceId, {
      intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: reply.attemptKey, bridgeBinding: reply.bridgeBinding
    });
    if (saved !== "recorded" && saved !== "already-recorded") return { state: "unconfirmed", anchor };
    return { state: "accepted", anchor };
  }

  async function send(spaceId, input) {
    const approval = targets(spaceId).find(record => record.memberId === input.memberId);
    if (!approval) return { state: "target-unavailable" };
    const result = store.recordDispatchIntent(spaceId, input, approval);
    const { intent } = result;
    if (!intent) return { state: result.state };
    const { attemptKey } = intent;
    const anchor = dispatchAnchor(attemptKey.slice(attemptKey.indexOf("-") + 1));
    if (result.accepted) return { state: "accepted", anchor };
    if (inFlight.has(attemptKey)) return inFlight.get(attemptKey);
    const pending = deliver(spaceId, approval, intent, anchor, input.attachment).finally(() => inFlight.delete(attemptKey));
    inFlight.set(attemptKey, pending);
    return pending;
  }

  return {
    employees(spaceId) {
      const allowed = targets(spaceId);
      if (!allowed.length) return [];
      return store.dispatchBindingsForSpace(spaceId)
        .filter(binding => allowed.some(approval => matches(approval, binding)))
        .map(({ memberId, name }) => ({ memberId, name }));
    },
    async submit(spaceId, { memberId, requestId, instruction, attachment = null }) {
      if (!positiveSafeInteger(memberId) || !validDispatchRequestId(requestId) ||
          !validVikaOrderText(instruction, 6000)) return { state: "invalid-order" };
      if (attachment && !parseTextAttachment(attachment)) return { state: "invalid-attachment" };
      const title = instruction.trim().split(/\r?\n/, 1)[0].slice(0, 80).toWellFormed();
      if (!validVikaOrderText(title, 200)) return { state: "invalid-order" };

      return send(spaceId, { memberId, requestId, title, instruction, attachment });
    },
    async resume(spaceId, anchor) {
      const original = store.reservedDispatchForAnchor(spaceId, anchor);
      if (!original) return { state: "target-unavailable" };
      return send(spaceId, original);
    }
  };
}
