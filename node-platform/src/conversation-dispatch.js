import { dispatchAnchor } from "./dispatch-results.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { positiveSafeInteger } from "./vika-identifiers.js";
import { submitVikaWorkOrder, validVikaOrderText } from "./vika-submit-order.js";

export function conversationDispatch(store, approvals) {
  const inFlight = new Map();
  const matches = (approval, binding) => approval.memberId === binding.memberId &&
    approval.bindingKey === binding.bindingKey && approval.generation === binding.generation;
  const targets = spaceId => approvals.filter(approval => approval.spaceId === spaceId);

  async function deliver(spaceId, approval, intent) {
    const reply = await submitVikaWorkOrder(approval, {
      key: intent.attemptKey, title: intent.title, text: intent.instruction
    });
    if (reply.state !== "accepted") return { state: reply.state };
    const saved = store.recordDispatchAcceptance(spaceId, {
      intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: reply.attemptKey, bridgeBinding: reply.bridgeBinding
    });
    if (saved !== "recorded" && saved !== "already-recorded") return { state: "unconfirmed" };
    return accepted(intent);
  }

  function accepted({ attemptKey }) {
    return { state: "accepted", anchor: dispatchAnchor(attemptKey.slice(attemptKey.indexOf("-") + 1)) };
  }

  return {
    employees(spaceId) {
      const allowed = targets(spaceId);
      if (!allowed.length) return [];
      return store.dispatchBindingsForSpace(spaceId)
        .filter(binding => allowed.some(approval => matches(approval, binding)))
        .map(({ memberId, name }) => ({ memberId, name }));
    },
    async submit(spaceId, { memberId, requestId, instruction }) {
      if (!positiveSafeInteger(memberId) || !validDispatchRequestId(requestId) ||
          !validVikaOrderText(instruction, 6000)) return { state: "invalid-order" };
      const title = instruction.trim().split(/\r?\n/, 1)[0].slice(0, 80).toWellFormed();
      if (!validVikaOrderText(title, 200)) return { state: "invalid-order" };

      const approval = targets(spaceId).find(record => record.memberId === memberId);
      if (!approval) return { state: "target-unavailable" };
      const result = store.recordDispatchIntent(spaceId, { memberId, requestId, title, instruction }, approval);
      const { intent } = result;
      if (!intent) return { state: result.state };
      if (result.accepted) return accepted(intent);
      if (inFlight.has(intent.attemptKey)) return inFlight.get(intent.attemptKey);
      const pending = deliver(spaceId, approval, intent).finally(() => inFlight.delete(intent.attemptKey));
      inFlight.set(intent.attemptKey, pending);
      return pending;
    }
  };
}
