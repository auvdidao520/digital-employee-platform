import { observedTerminalState } from "./task-triage.js";
import { parseTextAttachment } from "../../tools/dep-connector-poc/text-attachment.mjs";
import { dispatchAnchor } from "./dispatch-anchors.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { positiveSafeInteger } from "./vika-identifiers.js";
import { readVikaArtifacts, readVikaRoundResult } from "./vika-work-order.js";
import { dispatchTitle, submitVikaWorkOrder } from "./vika-submit-order.js";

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

  function reportTarget(spaceId, intent, pinned) {
    if (!pinned) return null;
    const binding = store.dispatchBindingsForSpace(spaceId).find(row => row.memberId === intent.memberId);
    if (!binding || binding.generation !== intent.bindingGeneration) return null;
    return targets(spaceId).find(approval => matches(approval, binding) &&
      approval.port === pinned.port && approval.expectedBinding === pinned.bridgeBinding) ?? null;
  }

  function scheduleTarget(spaceId, memberId) {
    const binding=store.dispatchBindingsForSpace(spaceId).find(row => row.memberId===memberId);
    return binding ? targets(spaceId).find(approval => matches(approval,binding)) ?? null : null;
  }

  const pendingReports = new Map();
  async function pullReport(spaceId, intent, pinned, approval) {
    const result = await readVikaRoundResult(approval, intent.attemptKey);
    if (reportTarget(spaceId, intent, pinned) !== approval) return "target-unavailable";
    if (result.state !== "result") {
      if (observedTerminalState(result.state)) {
        try {
          const saved = store.recordDispatchTerminalObservation(spaceId, {
            intentId: intent.id, bindingGeneration: intent.bindingGeneration,
            attemptKey: intent.attemptKey, bridgeBinding: pinned.bridgeBinding
          }, result.state, Date.now());
          if (!saved) return "observation-not-saved";
        } catch (error) {
          console.error("原实例回执记录失败", error);
          return "observation-not-saved";
        }
      }
      return result.state;
    }
    const outcome = store.recordDispatchResult(spaceId, {
      intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: intent.attemptKey, bridgeBinding: pinned.bridgeBinding
    }, result);
    return outcome === "recorded" || outcome === "already-recorded" ? outcome : "unavailable";
  }

  return {
    async artifacts(spaceId, anchor, fileId) {
      const intent=store.reservedDispatchForAnchor(spaceId,anchor);
      if (!intent?.accepted) return {state:"missing"};
      const report=store.dispatchResultForSpace(spaceId,intent.id);
      if (!report) return {state:"missing"};
      const pinned=store.dispatchReportDestination(spaceId,intent.id);
      const approval=reportTarget(spaceId,intent,pinned);
      if (!approval) return {state:"unavailable"};
      const result=await readVikaArtifacts(approval,intent.attemptKey,report,fileId);
      if (reportTarget(spaceId,intent,pinned)!==approval) return {state:"unavailable"};
      if (result.state==="missing" && fileId===null) return {state:"ready",files:[]};
      return result;
    },
    async refreshReport(spaceId, anchor) {
      const intent = store.reservedDispatchForAnchor(spaceId, anchor);
      if (!intent?.accepted) return "not-found";
      if (store.dispatchResultForSpace(spaceId, intent.id)) return "already-recorded";
      const pinned = store.dispatchReportDestination(spaceId, intent.id);
      const approval = reportTarget(spaceId, intent, pinned);
      if (!approval) return "target-unavailable";
      const key = intent.attemptKey;
      if (pendingReports.has(key)) return pendingReports.get(key);
      if (pendingReports.size >= 8) return "busy";
      const attempt = pullReport(spaceId, intent, pinned, approval).finally(() => pendingReports.delete(key));
      pendingReports.set(key, attempt);
      return attempt;
    },
    triage(spaceId, filter) { return store.dispatchTriageForSpace(spaceId, filter, approvals); },
    employees(spaceId) {
      const allowed = targets(spaceId);
      if (!allowed.length) return [];
      return store.dispatchBindingsForSpace(spaceId)
        .filter(binding => allowed.some(approval => matches(approval, binding)))
        .map(({ memberId, name }) => ({ memberId, name }));
    },
    scheduleTarget,
    async submit(spaceId, { memberId, requestId, instruction, attachment = null }, original = null) {
      const title=dispatchTitle(instruction);
      if (!positiveSafeInteger(memberId) || !validDispatchRequestId(requestId) || !title) return { state:"invalid-order" };
      if (attachment && !parseTextAttachment(attachment)) return { state:"invalid-attachment" };
      if (original) {
        const approval=scheduleTarget(spaceId,memberId);
        if (!approval || !matches(approval,original) || approval.port!==original.port ||
            approval.expectedBinding!==original.expectedBinding) return { state:"target-unavailable" };
      }
      return send(spaceId,{memberId,requestId,title,instruction,attachment});
    },
    async resume(spaceId, anchor) {
      const original = store.reservedDispatchForAnchor(spaceId, anchor);
      if (!original) return { state: "target-unavailable" };
      return send(spaceId, original);
    }
  };
}
