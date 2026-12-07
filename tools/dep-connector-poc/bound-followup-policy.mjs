import { createHash } from "node:crypto";
import { mkdirSync,readFileSync,renameSync,writeFileSync } from "node:fs";
import { join } from "node:path";

const followupEvent=/^dep-task-[1-9][0-9]*-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-q(?:[1-9]|[1-4][0-9]|50)(?![\s\S])/i;
const markerName="native-bound-followups.json";
const policies=new WeakSet();
export const isFollowupEnvelope = eventId => typeof eventId==="string" && followupEvent.test(eventId);
const fingerprint = text => createHash("sha256").update(text).digest("hex");

function processStart(pid) {
  if (process.platform!=="linux" || !Number.isSafeInteger(pid) || pid<=0) return null;
  try {
    const proc=readFileSync("/proc/"+pid+"/stat","utf8");
    const data=proc.slice(proc.lastIndexOf(")")+2).split(" ");
    return data[0]==="Z" ? null : data[19] ?? null;
  } catch { return null; }
}

export function nativePolicyReady(stateDir,name=markerName,expectedPid=null) {
  try {
    const info=JSON.parse(readFileSync(join(stateDir,name),"utf8"));
    return info.version===1 && (expectedPid===null || info.pid===expectedPid) && typeof info.started==="string" && processStart(info.pid)===info.started;
  } catch { return false; }
}

function guardPath(stateDir,eventId) {
  if (!isFollowupEnvelope(eventId)) return null;
  return join(stateDir,"native-route-guards",eventId+".json");
}

export function readRouteGuard(stateDir,eventId) {
  const path=guardPath(stateDir,eventId);
  if (!path) return null;
  try {
    const entry=JSON.parse(readFileSync(path,"utf8"));
    return /^t[1-9][0-9]{0,6}(?![\s\S])/.test(entry.taskId) &&
      Number.isSafeInteger(entry.baseRound) && entry.baseRound>0 &&
      typeof entry.digest==="string" && /^[a-f0-9]{64}(?![\s\S])/.test(entry.digest) ? entry : null;
  } catch { return null; }
}

export function recordRouteGuard(stateDir,eventId,input) {
  const path=guardPath(stateDir,eventId);
  if (!path) return false;
  const payload={taskId:input.taskId,baseRound:input.round,digest:fingerprint(input.text)};
  try {
    mkdirSync(join(stateDir,"native-route-guards"),{recursive:true,mode:0o700});
    writeFileSync(path,JSON.stringify(payload),{mode:0o600,flag:"wx"});
    return true;
  } catch (error) {
    if (error.code!=="EEXIST") throw error;
    const existing=readRouteGuard(stateDir,eventId);
    return existing?.taskId===payload.taskId && existing?.baseRound===payload.baseRound && existing?.digest===payload.digest;
  }
}

export function routeGuardMatchesEnvelope(stateDir,envelope) {
  const guard=readRouteGuard(stateDir,envelope.id);
  return guard && typeof envelope.content?.text==="string" && guard.digest===fingerprint(envelope.content.text) &&
    envelope.content?.title==="续接原工单 "+guard.taskId;
}

function violation() {
  return Object.assign(new Error("This bound input can only reopen its verified original task and round"),{code:"bound_followup_mismatch"});
}

// Optional policy for the dedicated platform-owned Vika image. Keep the
// native executor and task store unchanged; enforce only guarded DEP inputs.
export function installBoundFollowupPolicy(TaskManager,stateDir) {
  if (policies.has(TaskManager.prototype)) throw Error("Bound follow-up policy is already installed");
  const start=processStart(process.pid);
  const beforeCreate=TaskManager.prototype.create, beforeRoute=TaskManager.prototype.route;
  if (!start || typeof beforeCreate!=="function" || typeof beforeRoute!=="function") throw Error("Unsupported dedicated Vika host");
  const boundRows=rows=>(rows ?? []).filter(row=>row.source==="dep" && followupEvent.test(row.event_id));
  TaskManager.prototype.create=function(request,...rest){
    if (boundRows(request?.rows).length) throw violation();
    return beforeCreate.call(this,request,...rest);
  };
  TaskManager.prototype.route=function(taskId,rows,role,...rest){
    const guarded=boundRows(rows);
    if (guarded.length && (guarded.length!==1 || rows.length!==1)) throw violation();
    for (const row of guarded) {
      const guard=readRouteGuard(stateDir,row.event_id);
      const task=this.get(taskId);
      if (!guard || role!=="owner" || taskId!==guard.taskId || task?.round!==guard.baseRound) throw violation();
    }
    return beforeRoute.call(this,taskId,rows,role,...rest);
  };
  policies.add(TaskManager.prototype);
  publishNativePolicy(stateDir,markerName);
}

export function publishNativePolicy(stateDir,name) {
  const start=processStart(process.pid);
  if (!start) throw Error("Native policy requires a dedicated Linux host");
  mkdirSync(stateDir,{recursive:true,mode:0o700});
  const pending=join(stateDir,name+"."+process.pid);
  writeFileSync(pending,JSON.stringify({version:1,pid:process.pid,started:start}),{mode:0o600,flag:"wx"});
  renameSync(pending,join(stateDir,name));
}
