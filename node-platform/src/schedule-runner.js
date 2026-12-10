import { validDispatchAnchor } from "./dispatch-state.js";

// Due-slot registration is decoupled from outbound dispatch: each step first
// registers every due plan (run row + next_due advance), then claims and
// dispatches up to maxConcurrent runs in parallel. One employee's slow
// original instance therefore cannot block another employee's registration
// or dispatch. Each claim keeps its own idempotency key, lease and original
// binding snapshot; the dispatch timeout (6s) stays well under the lease
// (30s), so an in-flight run is never re-claimed by a later step.
export function createScheduleRunner(store, dispatch, { clock = Date.now, log = console, maxConcurrent = 4 } = {}) {
  const inflight = new Set();
  async function dispatchClaim(claim) {
    let result;
    try {
      result=await dispatch.submit(claim.spaceId,{
        memberId:claim.memberId,requestId:claim.requestId,instruction:claim.instruction
      },claim,{id:claim.id,key:claim.leaseKey,now:clock()});
    } catch (error) {
      // No terminal result is known. A pre-reservation database failure and a
      // post-send crash both recover from this lease with the original key.
      log.error("定时派工暂时无法保存，租约到期后恢复原请求",error);
      return true;
    }
    if (result.state === "lease-stale") return true;
    const anchor = validDispatchAnchor(result.anchor) ? result.anchor : null;
    const state = result.state === "accepted" && !anchor ? "unconfirmed" : {
      accepted:"accepted", unconfirmed:"unconfirmed", "target-unavailable":"target-unavailable",
      rejected:"rejected", conflict:"conflict", "request-conflict":"conflict",
      "invalid-order":"rejected", "authorization-failed":"unconfirmed"
    }[result.state] ?? "unconfirmed";
    store.finishDailySchedule(claim,state);
    return true;
  }
  return {
    // Resolves true when this step dispatched something, or when earlier
    // dispatches are still in flight; false only when nothing is due and
    // nothing is in flight.
    step() {
      store.registerDueDailySchedules(clock());
      const launched=[];
      while (inflight.size < maxConcurrent) {
        const claim=store.claimDailySchedule(clock());
        if (!claim) break;
        const task=dispatchClaim(claim).finally(()=>{inflight.delete(task);});
        inflight.add(task);
        launched.push(task);
      }
      if (launched.length) return Promise.all(launched).then(()=>true);
      if (inflight.size) return Promise.all([...inflight]).then(()=>true);
      return Promise.resolve(false);
    }
  };
}
