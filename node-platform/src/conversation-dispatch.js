import { declaredArtifacts } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { observedTerminalState } from "./task-triage.js";
import { parseTextAttachment } from "../../tools/dep-connector-poc/text-attachment.mjs";
import { dispatchAnchor } from "./dispatch-anchors.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { positiveSafeInteger } from "./vika-identifiers.js";
import { readVikaArtifacts, readVikaFollowup, readVikaRoundResult, readVikaStop, submitVikaFollowup } from "./vika-work-order.js";
import { dispatchTitle, submitVikaWorkOrder } from "./vika-submit-order.js";

export function conversationDispatch(store, approvals) {
  const inFlight = new Map();
  const matches = (approval, binding) => approval.memberId === binding.memberId &&
    approval.bindingKey === binding.bindingKey && approval.generation === binding.generation;
  const targets = spaceId => approvals.filter(approval => approval.spaceId === spaceId);
  function deliveryRestriction(spaceId,approval) {
    const {memberId,generation,expectedBinding}=approval;
    if (store.isDispatchPaused(spaceId,memberId,generation)) return "paused";
    if (store.dispatchRuntimeConflict(spaceId,memberId,generation,expectedBinding)) return "runtime-conflict";
    return null;
  }
  const eligible = (spaceId,binding,approval)=>matches(approval,binding)&&!deliveryRestriction(spaceId,approval);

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

  async function send(spaceId, input, scheduleLease = null) {
    const approval = targets(spaceId).find(record => record.memberId === input.memberId);
    if (!approval) return { state: "target-unavailable" };
    const result = store.recordDispatchIntent(spaceId, input, approval, scheduleLease);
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
    return binding ? targets(spaceId).find(approval => eligible(spaceId,binding,approval)) ?? null : null;
  }

  // A saved plan stays bound to its original instance. It is available only
  // while that exact binding (generation, key, bridge port and marker) is
  // still the approved target; a rebound employee never silently adopts it.
  // An employee pause is temporary and separate, so it does not count here.
  function schedulePlanTarget(spaceId, plan) {
    const binding=store.dispatchBindingsForSpace(spaceId).find(row => row.memberId===plan.memberId);
    if (!binding || binding.generation!==plan.generation || binding.bindingKey!==plan.bindingKey) return null;
    return targets(spaceId).find(approval => matches(approval,plan) &&
      approval.port===plan.port && approval.expectedBinding===plan.expectedBinding &&
      !store.dispatchRuntimeConflict(spaceId,plan.memberId,plan.generation,plan.expectedBinding)) ?? null;
  }

  function recordTerminal(spaceId,intent,pinned,state,stillAllowed) {
    try {
      return store.recordDispatchTerminalObservation(spaceId, {
        intentId:intent.id,bindingGeneration:intent.bindingGeneration,
        attemptKey:intent.attemptKey,bridgeBinding:pinned.bridgeBinding
      },state,Date.now(),stillAllowed);
    } catch (error) {
      console.error("原实例回执记录失败",error);
      return false;
    }
  }

  const pendingReports = new Map();
  async function pullReport(spaceId, intent, pinned, approval, stillAllowed) {
    const result = await readVikaRoundResult(approval, intent.attemptKey);
    if (stillAllowed && !stillAllowed()) return "authority-revoked";
    if (reportTarget(spaceId, intent, pinned) !== approval) return "target-unavailable";
    if (result.state !== "result") {
      // A verified empty final report means the original instance ended without
      // a successful report; record that terminal fact so the triage board can
      // find it, while callers still see "no-result" for the detail notice.
      const observed = result.state === "no-result" ? "ended-without-result" : result.state;
      if (observedTerminalState(observed) &&
          !recordTerminal(spaceId,intent,pinned,observed,stillAllowed)) return "observation-not-saved";
      return result.state;
    }
    const outcome = store.recordDispatchResult(spaceId, {
      intentId: intent.id, bindingGeneration: intent.bindingGeneration,
      attemptKey: intent.attemptKey, bridgeBinding: pinned.bridgeBinding
    }, result, stillAllowed);
    if (outcome === "authority-revoked") return outcome;
    return outcome === "recorded" || outcome === "already-recorded" ? outcome : "unavailable";
  }

  function followupTarget(spaceId, anchor) {
    const intent=store.reservedDispatchForAnchor(spaceId,anchor);
    if (!intent?.accepted || !store.dispatchResultForSpace(spaceId,intent.id)) return null;
    const pinned=store.dispatchReportDestination(spaceId,intent.id);
    return {intent,pinned,approval:reportTarget(spaceId,intent,pinned)};
  }

  const pendingFollowups=new Map();
  function singleFollowup(key,run) {
    if (pendingFollowups.has(key)) return pendingFollowups.get(key);
    if (pendingFollowups.size>=8) return Promise.resolve("busy");
    const action=run().finally(()=>pendingFollowups.delete(key));
    pendingFollowups.set(key,action);
    return action;
  }

  function enqueueFollowup(spaceId,target,item) {
    if (!target.approval || deliveryRestriction(spaceId,target.approval)) return "target-unavailable";
    if (item.state!=="reserved") return item.state;
    const {intent,pinned,approval}=target;
    return singleFollowup(intent.attemptKey+":"+item.seq,async()=>{
      const result=await submitVikaFollowup(approval,intent.attemptKey,item);
      if (reportTarget(spaceId,intent,pinned)!==approval) return "target-unavailable";
      if (result.state==="queued" || result.state==="conflict") {
        if (!store.markWorkFollowup(spaceId,intent.id,item.seq,result)) return "unconfirmed";
      }
      // 412/400/413 are explicit refusals before queueing: record the
      // terminal rejection so it cannot lock later follow-ups. Anything
      // else (timeout, 5xx, malformed 202) stays 'reserved' and must be
      // reconciled under its original seq before a new round opens.
      if (result.state==="capability-unavailable" || result.state==="rejected") {
        if (!store.markWorkFollowup(spaceId,intent.id,item.seq,{state:"rejected"})) return "unconfirmed";
      }
      return result.state;
    });
  }

  const archivesInProgress=new Map();
  async function collectArchive(principal,intent,pinned,approval,report) {
    const files=declaredArtifacts(report);
    if (!files.length) return "missing";
    const verified=await Promise.all(files.map(async file=>{
      const result=await readVikaArtifacts(approval,intent.attemptKey,report,file.id);
      return result.state==="ready" && result.name===file.name ? {...file,bytes:result.bytes} : null;
    }));
    if (verified.some(file=>file===null) || reportTarget(principal.spaceId,intent,pinned)!==approval) return "unavailable";
    return store.saveDeliveryArchive(principal,intent.id,approval,verified);
  }

  return {
    async nativeStop(spaceId,anchor,submit=false) {
      const intent=store.reservedDispatchForAnchor(spaceId,anchor);
      if(!intent?.accepted)return "missing";
      const pinned=store.dispatchReportDestination(spaceId,intent.id);
      const approval=reportTarget(spaceId,intent,pinned);
      if(!approval)return "unavailable";
      if (submit && store.dispatchResultForSpace(spaceId,intent.id)) return "already-ended";
      const status=await readVikaStop(approval,intent.attemptKey,submit);
      if(reportTarget(spaceId,intent,pinned)!==approval)return "unavailable";
      if ((status.state==="stopped" || status.state==="observed-stopped") &&
          !recordTerminal(spaceId,intent,pinned,"stopped")) return "stopped-not-saved";
      return status.state;
    },
    followups(spaceId,anchor,page=1) {
      const source=followupTarget(spaceId,anchor);
      if (!source) return null;
      const history=store.workFollowupPageForSpace(spaceId,source.intent.id,page);
      return history ? { ...history, available:Boolean(source.approval),
        newWorkBlocked:source.approval ? deliveryRestriction(spaceId,source.approval) : null } : null;
    },
    async startFollowup(spaceId,anchor,requestId,instruction) {
      const source=followupTarget(spaceId,anchor);
      if (!source) return "missing";
      if (!source.approval || deliveryRestriction(spaceId,source.approval)) return "target-unavailable";
      const result=store.reserveWorkFollowup(spaceId,source.intent.id,requestId,instruction);
      return result.item ? enqueueFollowup(spaceId,source,result.item) : result.state;
    },
    async retryFollowup(spaceId,anchor,seq) {
      const source=followupTarget(spaceId,anchor);
      if (!source) return "missing";
      const item=store.workFollowupForSpace(spaceId,source.intent.id,seq);
      if (!item) return "missing";
      if (item.state!=="rejected") return enqueueFollowup(spaceId,source,item);
      // Only the latest rejected round may reopen; an older one is history
      // once a newer round exists, whatever that round's outcome was.
      const [latest]=store.workFollowupsForSpace(spaceId,source.intent.id) ?? [];
      if (latest?.seq!==seq) return "superseded";
      const reopened=store.reopenWorkFollowup(spaceId,source.intent.id,seq);
      return reopened ? enqueueFollowup(spaceId,source,reopened) : "blocked";
    },
    async refreshFollowup(spaceId,anchor,seq) {
      const source=followupTarget(spaceId,anchor);
      if (!source) return "missing";
      const {intent,pinned,approval}=source;
      if (!approval) return "target-unavailable";
      const item=store.workFollowupForSpace(spaceId,intent.id,seq);
      if (!item) return "missing";
      if (["result","ended","mismatch","rejected"].includes(item.state)) return item.state;
      const status=await readVikaFollowup(approval,intent.attemptKey,item);
      if (reportTarget(spaceId,intent,pinned)!==approval) return "target-unavailable";
      const {state,taskId}=status;
      const mark={
        "in-progress":"running","awaiting-report":"running","handed-back":"ended",
        "ended-without-result":"ended",stopped:"ended","no-result":"ended","result":"result","mismatch":"mismatch"
      }[state];
      if (!mark || (mark!=="mismatch" && !taskId)) return state;
      return store.markWorkFollowup(spaceId,intent.id,seq,{...status,state:mark}) ? mark : "unconfirmed";
    },
    async archiveArtifacts(principal,anchor) {
      const {spaceId}=principal;
      const intent=store.reservedDispatchForAnchor(spaceId,anchor);
      if (!intent?.accepted) return "missing";
      const previous=store.deliveryArchiveForSpace(spaceId,intent.id,null);
      if (previous?.archived) return "already-archived";
      const report=store.dispatchResultForSpace(spaceId,intent.id);
      if (!report) return "missing";
      const pinned=store.dispatchReportDestination(spaceId,intent.id);
      const approval=reportTarget(spaceId,intent,pinned);
      if (!approval) return "unavailable";
      const key=intent.attemptKey;
      if (archivesInProgress.has(key)) return archivesInProgress.get(key);
      if (archivesInProgress.size>=4) return "busy";
      const work=collectArchive(principal,intent,pinned,approval,report).finally(()=>archivesInProgress.delete(key));
      archivesInProgress.set(key,work);
      return work;
    },
    async artifacts(spaceId, anchor, fileId) {
      const intent=store.reservedDispatchForAnchor(spaceId,anchor);
      if (!intent?.accepted) return {state:"missing"};
      const saved=store.deliveryArchiveForSpace(spaceId,intent.id,fileId);
      if (saved) return saved;
      const report=store.dispatchResultForSpace(spaceId,intent.id);
      if (!report) return {state:"missing"};
      const pinned=store.dispatchReportDestination(spaceId,intent.id);
      const approval=reportTarget(spaceId,intent,pinned);
      if (!approval) return {state:"unavailable"};
      const result=await readVikaArtifacts(approval,intent.attemptKey,report,fileId);
      if (reportTarget(spaceId,intent,pinned)!==approval) return {state:"unavailable"};
      // readVikaArtifacts returns a ready empty list itself when the report
      // declares no files, so a missing list here means declared files could
      // not be verified against the original instance; never fold that into
      // a successful empty list. A missing single file stays missing.
      if (result.state==="missing" && fileId===null) return {state:"unavailable"};
      return result;
    },
    async refreshReport(spaceId, anchor, guard = null) {
      const intent = store.reservedDispatchForAnchor(spaceId, anchor);
      if (!intent?.accepted) return "not-found";
      if (store.dispatchResultForSpace(spaceId, intent.id)) return "already-recorded";
      const pinned = store.dispatchReportDestination(spaceId, intent.id);
      const approval = reportTarget(spaceId, intent, pinned);
      if (!approval) return "target-unavailable";
      // A page refresh and a credential-bound tool call do not share a write authorization.
      const key = intent.attemptKey + (guard ? ":"+guard.slot : ":owner");
      if (pendingReports.has(key)) return pendingReports.get(key);
      if (pendingReports.size >= 8) return "busy";
      const attempt = pullReport(spaceId, intent, pinned, approval, guard?.stillAllowed).finally(() => pendingReports.delete(key));
      pendingReports.set(key, attempt);
      return attempt;
    },
    triage(spaceId, filter) { return store.dispatchTriageForSpace(spaceId, filter, approvals); },
    employees(spaceId) {
      const allowed = targets(spaceId);
      if (!allowed.length) return [];
      return store.dispatchBindingsForSpace(spaceId)
        .filter(binding => allowed.some(approval => eligible(spaceId,binding,approval)))
        .map(({ memberId, name }) => ({ memberId, name }));
    },
    scheduleTarget,
    schedulePlanTarget,
    async submit(spaceId, { memberId, requestId, instruction, attachment = null }, original = null, scheduleLease = null) {
      const title=dispatchTitle(instruction);
      if (!positiveSafeInteger(memberId) || !validDispatchRequestId(requestId) || !title) return { state:"invalid-order" };
      if (attachment && !parseTextAttachment(attachment)) return { state:"invalid-attachment" };
      if (original) {
        const approval=scheduleTarget(spaceId,memberId);
        if (!approval || !matches(approval,original) || approval.port!==original.port ||
            approval.expectedBinding!==original.expectedBinding) return { state:"target-unavailable" };
      }
      return send(spaceId,{memberId,requestId,title,instruction,attachment},scheduleLease);
    },
    async resume(spaceId, anchor) {
      const original = store.reservedDispatchForAnchor(spaceId, anchor);
      if (!original) return { state: "target-unavailable" };
      return send(spaceId, original);
    }
  };
}
