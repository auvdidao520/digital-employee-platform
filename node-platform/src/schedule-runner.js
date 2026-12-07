import { validDispatchAnchor } from "./dispatch-state.js";

export function createScheduleRunner(store, dispatch, { clock = Date.now, log = console } = {}) {
  let active;
  async function runOne() {
    const claim=store.claimDailySchedule(clock());
    if (!claim) return false;
    let result;
    try {
      result=await dispatch.submit(claim.spaceId,{
        memberId:claim.memberId,requestId:claim.requestId,instruction:claim.instruction
      },claim);
    } catch (error) {
      log.error("定时派工暂时无法核实",error);
      result={state:"unconfirmed"};
    }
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
    step() {
      if (!active) active=runOne().finally(()=>{active=null;});
      return active;
    }
  };
}
