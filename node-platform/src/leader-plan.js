// Only normalize an already owner-authorized leader plan. No dispatch occurs here.
import { positiveSafeInteger } from "./vika-identifiers.js";
import { dispatchTitle, serializeVikaOrder } from "./vika-submit-order.js";

const stepKey = /^[a-z][a-z0-9_-]{0,31}(?![\s\S])/;

// The actual attempt ID may have 16 digits; validate using the maximum
// transport overhead so an approved step will still fit when it is reserved.
const largestAttemptKey = "9007199254740991-00000000-0000-0000-0000-000000000000";
function validStepText(text) {
  const title = dispatchTitle(text);
  return title !== null && serializeVikaOrder({key:largestAttemptKey,title,text}) !== null;
}

export function validateLeaderPlan(input, { budget, allowedEmployees }) {
  if (!Number.isInteger(budget) || budget<1 || budget>8 ||
      !Array.isArray(input) || !input.length || input.length>budget) return {state:"over-budget"};
  const steps=new Map();
  for (const row of input) {
    if (!row || Object.keys(row).length!==4 || !["id","employee","text","dependsOn"].every(key=>Object.hasOwn(row,key)) ||
        typeof row.id!=="string" || !stepKey.test(row.id) || steps.has(row.id) || !positiveSafeInteger(row.employee) ||
        !Array.isArray(row.dependsOn) || row.dependsOn.length>budget ||
        new Set(row.dependsOn).size!==row.dependsOn.length || row.dependsOn.some(id=>typeof id!=="string" || !stepKey.test(id)) ||
        !validStepText(row.text)) return {state:"invalid"};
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
