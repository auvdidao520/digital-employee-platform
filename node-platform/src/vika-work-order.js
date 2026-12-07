import { validFollowupSequence, validFollowupText } from "./work-followups.js";
import { artifactIdPattern, checkedArtifactBytes, declaredArtifacts, validArtifactMetadata } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { requestVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { validBridgeBinding, validNativeTaskId, positiveSafeInteger, validDispatchAttemptKey } from "./vika-identifiers.js";

const nativeStates = new Set(["queued", "running", "waiting", "done", "blocked", "dropped", "failed", "stopped"]);
const noResult = state => ({ state });
const roundStatesWithoutEvidence = new Set([
  "not-observed", "ambiguous", "handed-back", "in-progress", "ended-without-result", "awaiting-report", "stopped"
]);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Backend primitive only. Callers must load the config and attempt key
// from the same authorized binding generation, never from browser input.
async function readBoundAttempt(config, key, { route, acceptsPayload, timeoutMs, suffix = "", missing = false }) {
  validateVikaBridgeConfig(config);
  if (!validDispatchAttemptKey(key)) throw new TypeError("无效的 Vika 派工编号");
  const { status, value } = await requestVikaBridgeJson(config, route + encodeURIComponent(key) + suffix, {
    expectedBinding: config.expectedBinding, timeoutMs, maxBytes: 512 * 1024
  });
  if (missing && status === 404) return noResult("missing");
  if (status === 401 || status === 403) return noResult("authorization-failed");
  if (status === 409) return noResult("binding-mismatch");
  if (status !== 200 || !validBridgeBinding(value?.binding) || value.key !== key ||
      !acceptsPayload(value)) return noResult("unavailable");
  if (value.binding !== config.expectedBinding) return noResult("binding-mismatch");
  return { state: "verified", value };
}

export async function readVikaWorkOrder(config, key, { timeoutMs = 2500 } = {}) {
  const response = await readBoundAttempt(config, key, {
    route: "/work-orders/", acceptsPayload: value => Array.isArray(value.orders), timeoutMs
  });
  if (response.state !== "verified") return response;
  const { value } = response;
  if (value.orders.length === 0) return noResult("not-observed");
  if (value.orders.length !== 1) return noResult("ambiguous");
  const order = value.orders[0];
  if (!validNativeTaskId(order?.id) || !nativeStates.has(order.status) ||
      [order.summary, order.question, order.draft].some(field => field !== null && typeof field !== "string")) {
    return noResult("unavailable");
  }
  const { id, status: nativeStatus, summary, question, draft } = order;
  return { state: "observed", order: { id, status: nativeStatus, summary, question, draft } };
}

// A selected report is evidence about the matching attempt, not a user-facing
// delivery receipt. Never fall back to the aggregate work-order draft.
export async function readVikaRoundResult(config, key, { timeoutMs = 2500 } = {}) {
  const response = await readBoundAttempt(config, key, {
    route: "/work-order-results/", acceptsPayload: value => isObject(value.result), timeoutMs
  });
  if (response.state !== "verified") return response;
  return validatedRoundResult(response.value.result);
}

function validatedRoundResult(result, includeIdentity = false) {
  const {state,taskId,round,reportId}=result ?? {};
  const hasIdentity=validNativeTaskId(taskId) && positiveSafeInteger(round);
  if (roundStatesWithoutEvidence.has(state)) return includeIdentity && hasIdentity ?
    {state,taskId,round} : noResult(state);
  if ((state!=="result" && state!=="no-result") || !hasIdentity || !positiveSafeInteger(reportId)) return noResult("unavailable");
  if (state==="no-result") return {state,taskId,round,reportId};
  const {summary,draft}=result;
  if (typeof summary!=="string" || typeof draft!=="string" || (!summary.trim() && !draft.trim())) return noResult("unavailable");
  return {state,taskId,round,reportId,summary,draft};
}

export async function readVikaFollowup(config,key,item,{timeoutMs=2500}={}) {
  if (!validFollowupSequence(item.seq)) return noResult("unavailable");
  const response=await readBoundAttempt(config,key,{
    route:"/work-order-followups/",suffix:"/"+item.seq,timeoutMs,
    acceptsPayload:value=>value.seq===item.seq && isObject(value.result)
  });
  if (response.state!=="verified") return noResult(response.state);
  const status=validatedRoundResult(response.value.result,true);
  if (status.taskId && (status.taskId!==item.taskId || status.round!==item.baseRound+1)) return noResult("mismatch");
  return status;
}

export async function submitVikaFollowup(config,key,item,{timeoutMs=6000}={}) {
  validateVikaBridgeConfig(config);
  if(!validDispatchAttemptKey(key) || !validFollowupSequence(item.seq) || !validFollowupText(item.instruction)) return noResult("rejected");
  const {status,value}=await requestVikaBridgeJson(config,"/work-order-followups/"+encodeURIComponent(key),{
    timeoutMs,maxBytes:4096,expectedBinding:config.expectedBinding,successStatus:202,
    body:JSON.stringify({seq:item.seq,baseSeq:item.baseSeq,taskId:item.taskId,
      round:item.baseRound,reportId:item.baseReport,text:item.instruction})
  });
  if(status===412) return noResult("capability-unavailable");
  if(status===409) return noResult("conflict");
  if(status===400 || status===413) return noResult("rejected");
  if(status!==202 || value?.queued!==true || value.binding!==config.expectedBinding || value.key!==key ||
      value.seq!==item.seq) return noResult("unconfirmed");
  return noResult("queued");
}


// Validate the native report identity in addition to the existing attempt and binding.
export async function readVikaArtifacts(config, key, report, fileId, { timeoutMs = 2500 } = {}) {
  if (fileId !== null && (typeof fileId !== "string" || !artifactIdPattern.test(fileId))) return { state:"missing" };
  const expected = new Set(declaredArtifacts(report).map(file=>file.id));
  if (!expected.size || (fileId!==null && !expected.has(fileId))) {
    return fileId===null ? {state:"ready",files:[]} : {state:"missing"};
  }
  const response=await readBoundAttempt(config,key,{
    route:"/work-order-artifacts/", timeoutMs, missing:true,
    suffix:fileId === null ? "" : "/" + fileId,
    acceptsPayload: value => isObject(value.report) && Array.isArray(value.files)
  });
  if (response.state!=="verified") return {state:response.state};
  const { report:actual, files }=response.value;
  if (actual.taskId!==report.taskId || actual.round!==report.round || actual.reportId!==report.reportId ||
      files.length>(fileId === null ? 5 : 1) || new Set(files.map(file=>file?.id)).size!==files.length ||
      !files.every(file=>validArtifactMetadata(file) && expected.has(file.id))) return {state:"unavailable"};
  if (fileId === null) return {state:"ready",files:files.map(({id,name,size})=>({id,name,size}))};
  const [file]=files;
  if (!file || file.id!==fileId) return {state:"missing"};
  const bytes=checkedArtifactBytes(file);
  return bytes===null ? {state:"unavailable"} : {state:"ready",name:file.name,bytes};
}


const stopStates = new Set(["idle","requested","stopped","observed-stopped","already-ended","wrong-round","additional-inputs","binding-changed"]);

export async function readVikaStop(config,key,request=false,{timeoutMs=2500}={}){
  validateVikaBridgeConfig(config);
  if(!validDispatchAttemptKey(key)) return noResult("unavailable");
  const {status,value}=await requestVikaBridgeJson(config,"/work-order-stop/"+encodeURIComponent(key),{
    timeoutMs,maxBytes:4096,expectedBinding:config.expectedBinding,
    ...(request ? {body:JSON.stringify({})} : {})
  });
  if(status===412) return noResult("unsupported");
  if(status===404) return noResult("not-observed");
  if(status!==200 || value?.key!==key || value.binding!==config.expectedBinding || !stopStates.has(value.state)) return noResult("unavailable");
  return noResult(value.state);
}
