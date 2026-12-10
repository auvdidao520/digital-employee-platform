// Keep the proposal and its original binding separate from execution.
import { randomUUID } from "node:crypto";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { validateLeaderPlan } from "./leader-plan.js";
import { validVikaOrderText } from "./vika-submit-order.js";
import { dispatchPauseLookup } from "./member-dispatch-control.js";

export const leaderGoalsMigration = `
  CREATE TABLE leader_goals (
    id TEXT PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    title TEXT NOT NULL,
    budget INTEGER NOT NULL CHECK(budget BETWEEN 1 AND 8),
    version INTEGER NOT NULL DEFAULT 0,
    draft TEXT,
    approved TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX leader_goals_by_space ON leader_goals(space_id,created_at);
`;

function targetOf({ generation, bindingKey, port, expectedBinding }) {
  return { generation, bindingKey, port, expectedBinding };
}

function sameTarget(expected, approval) {
  return expected.generation === approval.generation && expected.bindingKey === approval.bindingKey &&
    expected.port === approval.port && expected.expectedBinding === approval.expectedBinding;
}

export function leaderGoalStore(db,transaction) {
  const save=db.prepare("INSERT INTO leader_goals (id,space_id,title,budget,created_at) VALUES (?,?,?,?,?)");
  const leader = db.prepare(`SELECT 1 FROM team_members m JOIN vika_bindings b ON b.member_id=m.id
    WHERE m.space_id=? AND m.id=? AND m.role='leader' AND b.generation=?
      AND b.binding_key=? AND b.state='pending_verification'`);
  function currentLeader(spaceId,binding) {
    return Boolean(binding && leader.get(spaceId,binding.memberId,binding.generation,binding.bindingKey));
  }
  const owns=db.prepare("SELECT 1 FROM spaces WHERE id=? AND owner_id=?");
  const scope=db.prepare("SELECT id,title,budget,version,draft,approved FROM leader_goals WHERE space_id=? AND id=?");
  const draft=db.prepare("UPDATE leader_goals SET draft=?,version=? WHERE space_id=? AND id=? AND approved IS NULL");
  const approve=db.prepare("UPDATE leader_goals SET approved=? WHERE space_id=? AND id=? AND version=? AND approved IS NULL");
  const recent = db.prepare(`SELECT id,title,budget,version,draft IS NOT NULL AS hasDraft,
    approved IS NOT NULL AS approved FROM leader_goals WHERE space_id=? ORDER BY created_at DESC, rowid DESC LIMIT 25`);
  function get(spaceId, id) {
    return validDispatchRequestId(id) ? scope.get(spaceId, id) : undefined;
  }
  const evidence = db.prepare(`SELECT k.anchor, r.task_id AS taskId, r.round, r.report_id AS reportId,
      substr(r.summary,1,800) AS summary,
      CASE WHEN r.intent_id IS NOT NULL THEN 'reported' WHEN o.state IS NOT NULL THEN 'ended'
           WHEN a.intent_id IS NOT NULL THEN 'accepted' ELSE 'unconfirmed' END AS state
      FROM dispatch_intents i JOIN dispatch_public_anchors k ON k.intent_id=i.id
      JOIN dispatch_destinations d ON d.intent_id=i.id
      JOIN vika_bindings b ON b.member_id=i.member_id AND b.generation=i.binding_generation
      LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id AND a.bridge_binding=d.bridge_binding
      LEFT JOIN dispatch_terminal_observations o ON o.intent_id=a.intent_id
      LEFT JOIN dispatch_results r ON r.intent_id=a.intent_id
      WHERE i.space_id=? AND i.request_id=? AND i.member_id=? AND i.binding_generation=?
        AND b.binding_key=? AND d.bridge_port=? AND d.bridge_binding=?`);
  const paused = dispatchPauseLookup(db);
  const currentBinding = db.prepare(`SELECT 1 FROM team_members m JOIN vika_bindings b ON b.member_id=m.id
    WHERE m.space_id=? AND m.id=? AND b.generation=? AND b.binding_key=? AND b.state='pending_verification'`);
  // Pausing is not a binding change: only report it while the approved
  // binding is still the employee's current one, so a rebound employee
  // keeps the original binding-unavailable refusal instead.
  function dispatchPaused(spaceId, step) {
    const { generation, bindingKey } = step.target;
    return Boolean(currentBinding.get(spaceId, step.employee, generation, bindingKey)) &&
      paused(spaceId, step.employee, generation);
  }
  function readEvidence(spaceId, step) {
    const { generation,bindingKey,port,expectedBinding } = step.target;
    return evidence.get(spaceId, step.requestId, step.employee, generation, bindingKey, port, expectedBinding);
  }
  function planStatus(spaceId, plan, includeReports = false) {
    const verified = new Map(plan.map(step => [step.id, readEvidence(spaceId, step)]));
    return plan.map(step => {
      const actual = verified.get(step.id);
      if (!actual) {
        if (!step.dependsOn.every(id => verified.get(id)?.state === "reported")) return {state:"blocked"};
        return {state:dispatchPaused(spaceId, step) ? "paused" : "ready"};
      }
      const {state,anchor,taskId,round,reportId,summary} = actual;
      const view = {state:state === "unconfirmed" && dispatchPaused(spaceId, step) ? "paused" : state, anchor};
      if (includeReports && state === "reported") {
        view.report = {taskId,round,reportId,summary:summary.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g,"").trim()};
      }
      return view;
    });
  }
  function view(spaceId, row, includeReports) {
    const records = row.approved ? JSON.parse(row.approved) : row.draft ? JSON.parse(row.draft).steps : [];
    const statuses = row.approved === null ? [] : planStatus(spaceId, records, includeReports);
    return {
      id: row.id, title: row.title, budget: row.budget, version: row.version,
      approved: row.approved !== null,
      steps: records.map(({ id, employee, text, dependsOn }, index) =>
        ({ id, employee, text, dependsOn, ...statuses[index] }))
    };
  }
  return {
    leaderGoalsForSpace(spaceId) {
      return recent.all(spaceId);
    },
    leaderGoalForSpace(spaceId, id, { includeReports = false } = {}) {
      return transaction(() => {
        const row = get(spaceId, id);
        return row ? view(spaceId,row,includeReports) : null;
      }, "read");
    },
    // Callers must authenticate the owner or the current leader binding before calling.
    leaderStepForReports(spaceId,id,stepId) {
      return transaction(() => {
        const goal = get(spaceId,id);
        if (!goal?.approved) return null;
        const step = JSON.parse(goal.approved).find(step=>step.id===stepId);
        return step ? readEvidence(spaceId,step) : null;
      }, "read");
    },
    leaderStepForExecution(spaceId,id,stepId) {
      return transaction(() => {
        const goal = get(spaceId,id);
        if (!goal?.approved) return {state:"missing"};
        const plan = JSON.parse(goal.approved);
        const found = plan.findIndex(step => step.id === stepId);
        if (found < 0) return {state:"missing"};
        const status = planStatus(spaceId,plan)[found];
        return ["ready","unconfirmed"].includes(status.state) ? { ...status, step:plan[found] } : status;
      }, "read");
    },
    createLeaderGoal(principal,{title,budget},now) {
      if (!validVikaOrderText(title,240) || !Number.isInteger(budget) || budget<1 || budget>8) return {state:"invalid"};
      return transaction(()=>{
        if (!owns.get(principal.spaceId,principal.accountId)) return {state:"missing"};
        const id=randomUUID();
        save.run(id,principal.spaceId,title,budget,now);
        return {state:"recorded",id};
      });
    },
    proposeLeaderSteps(spaceId,id,steps,eligible,leaderBinding) {
      return transaction(()=>{
        const goal = get(spaceId, id);
        if(!goal)return {state:"missing"};
        if(goal.approved)return {state:"locked"};
        if (!currentLeader(spaceId,leaderBinding)) return {state:"leader-unavailable"};
        const approvedById=new Map(eligible.map(row=>[row.memberId,row]));
        const decision=validateLeaderPlan(steps,{budget:goal.budget,allowedEmployees:new Set(approvedById.keys())});
        if(decision.state!=="ready")return decision;
        const {memberId,generation,bindingKey} = leaderBinding;
        const payload=JSON.stringify({leader:{memberId,generation,bindingKey},
          steps:decision.steps.map(step => ({...step,target:targetOf(approvedById.get(step.employee))}))});
        if(goal.draft===payload)return {state:"recorded",version:goal.version};
        const version=goal.version+1;
        draft.run(payload,version,spaceId,id);
        return {state:"recorded",version};
      });
    },
    approveLeaderSteps(principal,id,version,eligible,leaderBinding) {
      return transaction(()=>{
        if (!owns.get(principal.spaceId,principal.accountId)) return {state:"missing"};
        const goal = get(principal.spaceId, id);
        if(!goal)return {state:"missing"};
        if(goal.version!==version || !goal.draft || goal.approved)return {state:"stale"};
        const approvedById=new Map(eligible.map(row=>[row.memberId,row]));
        if (!currentLeader(principal.spaceId,leaderBinding)) return {state:"leader-unavailable"};
        const { leader: proposer, steps } = JSON.parse(goal.draft);
        if (!proposer || proposer.memberId !== leaderBinding.memberId || proposer.generation !== leaderBinding.generation ||
            proposer.bindingKey !== leaderBinding.bindingKey) return {state:"leader-unavailable"};
        const checked = validateLeaderPlan(steps.map(({ target, ...step }) => step),{
          budget:goal.budget,allowedEmployees:new Set(steps.map(step=>step.employee))
        });
        if (checked.state !== "ready") return {state:"invalid"};
        if (steps.some(step => !approvedById.has(step.employee) || !sameTarget(step.target,approvedById.get(step.employee)))) {
          return {state:"employee-unavailable"};
        }
        const plan = steps.map(step => ({...step,requestId:randomUUID()}));
        return approve.run(JSON.stringify(plan),principal.spaceId,id,version).changes===1 ? {state:"approved"} : {state:"stale"};
      });
    }
  };
}
