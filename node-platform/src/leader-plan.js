// Only normalize an already owner-authorized leader plan. No dispatch occurs here.
import { positiveSafeInteger } from "./vika-identifiers.js";
import { dispatchTitle } from "./vika-submit-order.js";

const stepKey = /^[a-z][a-z0-9_-]{0,31}(?![\s\S])/;

export function validateLeaderPlan(input, { budget, allowedEmployees }) {
  if (!Number.isInteger(budget) || budget<1 || budget>8 ||
      !Array.isArray(input) || !input.length || input.length>budget) return {state:"over-budget"};
  const steps=new Map();
  for (const row of input) {
    if (!row || Object.keys(row).length!==4 || !["id","employee","text","dependsOn"].every(key=>Object.hasOwn(row,key)) ||
        typeof row.id!=="string" || !stepKey.test(row.id) || steps.has(row.id) || !positiveSafeInteger(row.employee) ||
        !Array.isArray(row.dependsOn) || row.dependsOn.length>budget ||
        new Set(row.dependsOn).size!==row.dependsOn.length || row.dependsOn.some(id=>typeof id!=="string" || !stepKey.test(id)) ||
        !dispatchTitle(row.text)) return {state:"invalid"};
    if (!allowedEmployees.has(row.employee)) return {state:"employee-unavailable"};
    steps.set(row.id,{id:row.id,employee:row.employee,text:row.text,dependsOn:[...row.dependsOn]});
  }
  for (const step of steps.values()) {
    if (step.dependsOn.some(id=>!steps.has(id))) return {state:"missing-dependency"};
  }
  const done=new Set(),active=new Set(),ordered=[];
  function resolve(id) {
    if (done.has(id)) return true;
    if (active.has(id)) return false;
    const step=steps.get(id);
    active.add(id);
    if (!step.dependsOn.every(resolve)) return false;
    active.delete(id);
    done.add(id);
    ordered.push(step);
    return true;
  }
  if (![...steps.keys()].every(resolve)) return {state:"cyclic"};
  return {state:"ready", steps:ordered};
}
