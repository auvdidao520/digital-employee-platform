import { dirname, join } from "node:path";
import { linkSync,mkdirSync,readFileSync,readdirSync,renameSync,unlinkSync,writeFileSync } from "node:fs";
import { nativePolicyReady, publishNativePolicy } from "./bound-followup-policy.mjs";

export const stopMarker = "native-bound-stop.json";
const keyPattern=/^[1-9][0-9]*-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;
const taskPattern=/^t[1-9][0-9]{0,6}(?![\s\S])/;
const outcomes=new Set(["stopped","observed-stopped","already-ended","wrong-round","additional-inputs","binding-changed"]);
const root=dir=>join(dir,"bound-stop");
const folder=(dir,kind)=>join(root(dir),kind);
const requestPath=(dir,key)=>join(folder(dir,"requests"),key+".json");
const resultPath=(dir,key)=>join(folder(dir,"receipts"),key+".json");
const originId=key=>"dep-task-"+key+"-a1";

function valid(slot) {
  return slot && typeof slot.key==="string" && keyPattern.test(slot.key) &&
    typeof slot.taskId==="string" && taskPattern.test(slot.taskId) &&
    Number.isSafeInteger(slot.round) && slot.round>0 &&
    typeof slot.binding==="string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(slot.binding);
}

function read(path) {
  try { return JSON.parse(readFileSync(path,"utf8")); } catch { return null; }
}

function publish(path,data) {
  const tmp=path+"."+process.pid+".tmp";
  writeFileSync(tmp,JSON.stringify(data),{mode:0o600});
  renameSync(tmp,path);
}

export function readBoundStopStatus(dir,key,binding) {
  if(!keyPattern.test(key)) return null;
  const receipt=read(resultPath(dir,key));
  if(valid(receipt) && receipt.key===key && receipt.binding===binding && outcomes.has(receipt.state)) return receipt.state;
  const pending=read(requestPath(dir,key));
  return valid(pending) && pending.key===key && pending.binding===binding ? "requested" : null;
}

export function registerBoundStop(dir,slot) {
  if(!valid(slot)) return false;
  const parent=folder(dir,"requests");
  mkdirSync(parent,{recursive:true,mode:0o700});
  const path=requestPath(dir,slot.key);
  // Publish the full request before the native consumer can claim it.
  const tmp=path+"."+process.pid+".tmp";
  try {
    writeFileSync(tmp,JSON.stringify(slot),{mode:0o600,flag:"wx"});
    try { linkSync(tmp,path); return true; }
    catch (error) {
      if(error.code!=="EEXIST") throw error;
      const existing=read(path);
      if (!existing && readBoundStopStatus(dir,slot.key,slot.binding)) return true;
      return valid(existing) && ["key","taskId","round","binding"].every(field=>existing[field]===slot[field]);
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* Atomic publication moved it. */ }
  }
}

export function applyBoundStop(manager,slot,currentBinding) {
  if(!valid(slot) || currentBinding!==slot.binding) return "binding-changed";
  const task=manager.get(slot.taskId);
  if(!task || task.round!==slot.round) return "wrong-round";
  const round=manager.roundOf(task);
  if(round.origin_source!=="dep" || round.origin_event!==originId(slot.key)) return "wrong-round";
  if(!manager.isLive(task)) return round.outcome==="stopped" ? "observed-stopped" : "already-ended";
  // 'seen' only means a worker claimed the input, not that it completed it.
  // Conservatively refuse any other still-owned input in this native round.
  const extra=manager.db.prepare(`
    SELECT 1 FROM task_inputs WHERE task_id=? AND round=? AND role='owner'
      AND seq IS NOT NULL AND seq IS NOT ? AND handed_back_at_ms IS NULL LIMIT 1
  `).get(task.id,slot.round,round.origin_seq);
  if(extra || manager.unseen(task.id).length) return "additional-inputs";
  const stopped=manager.stop(task.id,"owner approved stop of exact DEP work order");
  return manager.roundOf(stopped).outcome==="stopped" ? "stopped" : null;
}

export function drainBoundStopRequests(manager,dir) {
  if(!nativePolicyReady(dir,stopMarker,process.pid)) return;
  mkdirSync(folder(dir,"receipts"),{recursive:true,mode:0o700});
  mkdirSync(folder(dir,"requests"),{recursive:true,mode:0o700});
  const marker=join(dirname(dir),".dep-binding-id");
  for (const name of readdirSync(folder(dir,"requests")).filter(name=>name.endsWith(".json")).slice(0,12)) {
    const path=join(folder(dir,"requests"),name);
    const slot=read(path);
    if(!valid(slot) || name!==slot.key+".json"){renameSync(path,path+".invalid");continue;}
    const prior=readBoundStopStatus(dir,slot.key,slot.binding);
    if(prior && prior!=="requested"){unlinkSync(path);continue;}
    const state=applyBoundStop(manager,slot,readFileSync(marker,"utf8").trim());
    if(!state)continue;
    publish(resultPath(dir,slot.key),{...slot,state});
    unlinkSync(path);
  }
}

export function installBoundStopPolicy(TaskManager,dir) {
  const methods=["restore","shutdown","get","roundOf","isLive","unseen","stop"];
  if(methods.some(name=>typeof TaskManager.prototype[name]!=="function")) throw Error("Unsupported native stop runtime");
  const restore=TaskManager.prototype.restore, shutdown=TaskManager.prototype.shutdown;
  const timers=new WeakMap();
  TaskManager.prototype.restore=function(...args){
    const result=restore.call(this,...args);
    if (!timers.has(this)) {
      publishNativePolicy(dir,stopMarker);
      const tick=()=>{
        try { drainBoundStopRequests(this,dir); }
        catch(error) { this.logger?.warn("bound_stop_check_failed",{error:String(error?.message ?? error)}); }
      };
      const timer=setInterval(tick,200).unref();
      timers.set(this,timer);
    }
    return result;
  };
  TaskManager.prototype.shutdown=function(...args){
    const timer=timers.get(this);
    if(timer){ clearInterval(timer);timers.delete(this); }
    if(nativePolicyReady(dir,stopMarker,process.pid)){
      try{unlinkSync(join(dir,stopMarker));}catch{/* Already gone. */}
    }
    return shutdown.call(this,...args);
  };
}
