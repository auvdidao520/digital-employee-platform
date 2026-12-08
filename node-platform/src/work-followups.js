import { runtimeOwnedByOtherBinding } from "./runtime-owner.js";
import { dispatchPauseLookup } from "./member-dispatch-control.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { validNativeTaskId, positiveSafeInteger } from "./vika-identifiers.js";
import { validVikaOrderText } from "./vika-submit-order.js";

export function workFollowupHref(anchor,back) {
  const params=new URLSearchParams({anchor});
  if (back) params.set(back.name,back.value);
  return "/tasks/followups?"+params;
}

export function validFollowupSequence(value) {
  return Number.isInteger(value) && value>0 && value<=50;
}

export function validFollowupText(value) {
  return validVikaOrderText(value,6000) && Buffer.byteLength(JSON.stringify({
    seq:50,baseSeq:49,taskId:"t1234567",round:Number.MAX_SAFE_INTEGER,reportId:Number.MAX_SAFE_INTEGER,text:value
  }))<=32_768;
}

export const workFollowupsMigration = `
  CREATE TABLE dispatch_followups (
    intent_id INTEGER NOT NULL REFERENCES dispatch_results(intent_id),
    seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 50),
    request_id TEXT NOT NULL,
    base_seq INTEGER NOT NULL,
    task_id TEXT NOT NULL,
    base_round INTEGER NOT NULL,
    base_report INTEGER NOT NULL,
    instruction TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('reserved','queued','running','ended','mismatch','conflict','result')),
    round INTEGER,
    report_id INTEGER,
    summary TEXT,
    draft TEXT,
    PRIMARY KEY(intent_id,seq),
    UNIQUE(intent_id,request_id)
  ) STRICT;
`;

export function workFollowupsStore(db, transaction) {
  const columns="f.seq,f.request_id AS requestId,f.base_seq AS baseSeq,f.task_id AS taskId,f.base_round AS baseRound,"+
    "f.base_report AS baseReport,f.instruction,f.state,f.round,f.report_id AS reportId,f.summary,f.draft";
  const parent=db.prepare(`
    SELECT r.task_id AS taskId,r.round,r.report_id AS reportId
    FROM dispatch_results r JOIN dispatch_intents i ON i.id=r.intent_id
    JOIN dispatch_acceptances a ON a.intent_id=i.id
    JOIN dispatch_destinations p ON p.intent_id=i.id AND p.bridge_binding=a.bridge_binding
    WHERE i.space_id=? AND i.id=?
  `);
  const currentSender=db.prepare(`SELECT i.member_id AS memberId,i.binding_generation AS generation,d.bridge_binding AS marker
    FROM dispatch_intents i JOIN vika_bindings b ON b.member_id=i.member_id AND b.generation=i.binding_generation
    JOIN dispatch_destinations d ON d.intent_id=i.id
    WHERE i.space_id=? AND i.id=? AND b.state='pending_verification'`);
  const paused=dispatchPauseLookup(db);
  const runtimeConflict=runtimeOwnedByOtherBinding(db);
  const list=db.prepare("SELECT "+columns+" FROM dispatch_followups f WHERE f.intent_id=? ORDER BY f.seq DESC LIMIT 10");
  const bySeq=db.prepare("SELECT "+columns+" FROM dispatch_followups f WHERE f.intent_id=? AND f.seq=?");
  const byRequest=db.prepare("SELECT "+columns+" FROM dispatch_followups f WHERE f.intent_id=? AND f.request_id=?");
  const insert=db.prepare(`
    INSERT INTO dispatch_followups(intent_id,seq,request_id,base_seq,task_id,base_round,base_report,instruction,state)
    VALUES (?,?,?,?,?,?,?,?,'reserved')
  `);
  const mark=db.prepare(`
    UPDATE dispatch_followups SET state=?,round=?,report_id=?,summary=?,draft=?
    WHERE intent_id=? AND seq=? AND state IN ('reserved','queued','running')
      AND (state<>'running' OR ?<>'queued')
  `);
  return {
    workFollowupsForSpace(spaceId,intentId) {
      return transaction(()=>parent.get(spaceId,intentId) ? list.all(intentId) : null,"read");
    },
    reserveWorkFollowup(spaceId,intentId,requestId,instruction) {
      if (!validDispatchRequestId(requestId) || !validFollowupText(instruction)) return {state:"invalid"};
      return transaction(()=>{
        const original=parent.get(spaceId,intentId);
        if (!original) return {state:"missing"};
        const sender=currentSender.get(spaceId,intentId);
        if (!sender||paused(spaceId,sender.memberId,sender.generation)||
            runtimeConflict(spaceId,sender.memberId,sender.generation,sender.marker)) return {state:"target-unavailable"};
        const prior=byRequest.get(intentId,requestId);
        if (prior) return prior.instruction===instruction ? {state:"existing",item:prior} : {state:"conflict"};
        const [latest]=list.all(intentId);
        const seq=(latest?.seq ?? 0)+1;
        if (!validFollowupSequence(seq) || (latest && latest.state!=="result")) return {state:"blocked"};
        const base=latest ?? original;
        insert.run(intentId,seq,requestId,latest?.seq ?? 0,original.taskId,base.round,base.reportId,instruction);
        return {state:"reserved",item:bySeq.get(intentId,seq)};
      });
    },
    workFollowupForSpace(spaceId,intentId,seq) {
      return transaction(()=>parent.get(spaceId,intentId) ? bySeq.get(intentId,seq) ?? null : null,"read");
    },
    markWorkFollowup(spaceId,intentId,seq,update) {
      return transaction(()=>{
        if (!parent.get(spaceId,intentId)) return false;
        const local=bySeq.get(intentId,seq);
        if (!local) return false;
        const {state,taskId,round,reportId,summary,draft}=update;
        if (!["queued","running","ended","mismatch","conflict","result"].includes(state)) return false;
        if (["running","ended","result"].includes(state) && (!validNativeTaskId(taskId) ||
            taskId!==local.taskId || !positiveSafeInteger(round) || round!==local.baseRound+1)) return false;
        if (state==="result" && (!positiveSafeInteger(reportId) || typeof summary!=="string" ||
            typeof draft!=="string" || (!summary.trim() && !draft.trim()) ||
            Buffer.byteLength(summary)+Buffer.byteLength(draft)>512*1024)) return false;
        return mark.run(state,round??null,reportId??null,summary??null,draft??null,intentId,seq,state).changes===1;
      });
    }
  };
}
