import assert from "node:assert/strict";
import { test } from "node:test";
import { validateLeaderPlan } from "../src/leader-plan.js";

test("leader plan is bounded by owner-authorized employees and dependency graph",()=>{
  const config={budget:3,allowedEmployees:new Set([1,3])};
  const form=[{id:"final",employee:3,text:"Summarize verified work",dependsOn:["research"]},
    {id:"research",employee:1,text:"Review the owner-approved sample",dependsOn:[]}];
  assert.deepEqual(validateLeaderPlan(form,config).steps.map(({id})=>id),["research","final"]);
  assert.equal(validateLeaderPlan(form,{...config,budget:1}).state,"over-budget");
  assert.equal(validateLeaderPlan([{...form[0],employee:2},form[1]],config).state,"employee-unavailable");
  assert.equal(validateLeaderPlan([{...form[0],spaceId:1},form[1]],config).state,"invalid");
  assert.equal(validateLeaderPlan([{...form[0],dependsOn:["other"]},form[1]],config).state,"missing-dependency");
  assert.equal(validateLeaderPlan([form[0],{...form[1],dependsOn:["final"]}],config).state,"cyclic");
});

test("rejects a proposal that does not fit the encoded work-order transport",()=>{
  const row={id:"too-large",employee:1,dependsOn:[]};
  const config={budget:1,allowedEmployees:new Set([1])};
  assert.equal(validateLeaderPlan([{...row,text:"Valid\t".repeat(800)}],config).state,"ready");
  assert.equal(validateLeaderPlan([{...row,text:"A"+"\x01".repeat(5999)}],config).state,"invalid");
});
