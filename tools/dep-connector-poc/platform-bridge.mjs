import { readBoundStopStatus,registerBoundStop,stopMarker } from "./bound-stop-policy.mjs";
import { nativePolicyReady, recordRouteGuard } from "./bound-followup-policy.mjs";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { attachmentReference, ensureTextAttachment, parseTextAttachment, storeTextAttachment } from "./text-attachment.mjs";
import { prepareRoundResult } from "./round-result.mjs";
import { localOutputReader } from "./read-local-output.mjs";

const data = resolve(process.env.DEP_RUNTIME_DATA || "/runtime/data");
const queue = resolve(data, "dep-state");
const engineUrl = process.env.DEP_ENGINE_URL || "http://127.0.0.1:18497";
const port = Number(process.env.DEP_BRIDGE_PORT || 18498);
const token = process.env.DEP_BRIDGE_TOKEN || "";
if (token.length < 32) throw new Error("DEP_BRIDGE_TOKEN must be at least 32 characters");
const native = new DatabaseSync(resolve(data, "superagent.sqlite3"), { readOnly: true });
const findOrders = native.prepare(
  "SELECT id, status, summary, question, draft, runtime FROM tasks WHERE origin_source = ? AND origin_event = ? ORDER BY created_at_ms, id"
);
// Persist with the runtime data, never derive from the platform task number.
// Operators must rotate this marker when replacing/restoring the native DB.
const marker = resolve(data, ".dep-binding-id");
try { writeFileSync(marker, randomUUID(), { flag: "wx", mode: 0o600 }); }
catch (error) { if (error.code !== "EEXIST") throw error; }
const binding = readFileSync(marker, "utf8").trim();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const eventKey = /^[1-9][0-9]*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
if (!uuid.test(binding)) throw new Error("Invalid binding marker");
let readRoundResult;
const outputReader=localOutputReader(process.env.DEP_ARTIFACT_WORKSPACE,native);
const eventIdFor = (key,n=0) => "dep-task-" + key + (n ? "-q"+n : "-a1");
const followupNumber = value => Number.isInteger(value) && value>0 && value<=50;
const nativeTaskId = value => typeof value==="string" && /^t[1-9][0-9]{0,6}(?![\s\S])/.test(value);
const nativeSequence = value => Number.isSafeInteger(value) && value>0;
let latestRound, stoppableTask;
const submit = fileURLToPath(new URL("./submit.mjs", import.meta.url));
try {
  accessSync(submit, constants.R_OK);
} catch {
  console.error(`Bridge cannot start: the submit script is missing or unreadable: ${submit}. Check the deployment: submit.mjs must be installed next to platform-bridge.mjs.`);
  process.exit(1);
}
function authorized(request) {
  const a = Buffer.from(request.headers.authorization || "");
  const b = Buffer.from("Bearer " + token);
  return a.length === b.length && timingSafeEqual(a, b);
}
function send(response, code, body) {
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}
async function readInput(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 32_768) throw new RangeError("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
async function connectorReady() {
  const response = await fetch(engineUrl + "/health", { signal: AbortSignal.timeout(2_000) });
  const status = await response.json();
  return response.ok && status.connectors?.dep?.running === true;
}
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
function readQueueJson(...parts) {
  try { return JSON.parse(readFileSync(resolve(queue, ...parts), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}
function connectorState() {
  const state = readQueueJson("state.json");
  if (state === undefined) return { events: {}, deliveries: {} };
  if (!isObject(state) || !isObject(state.events) || !isObject(state.deliveries)) {
    throw new Error("Invalid connector state");
  }
  return state;
}
function committedEnvelope(id) {
  const { events } = connectorState();
  if (!Object.hasOwn(events, id)) return undefined;
  const envelope = events[id]?.envelope;
  if (!isObject(envelope)) throw new Error("Missing committed envelope");
  return envelope;
}
function claimedLegacyQueues() {
  try { return readdirSync(queue).filter(name => name.startsWith("queue.json.processing-")); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}
function legacyEnvelopes(name, id) {
  const entries = readQueueJson(name);
  if (entries === undefined) return [];
  if (!Array.isArray(entries) || entries.some(entry => !isObject(entry) || typeof entry.id !== "string")) {
    throw new Error("Invalid legacy queue");
  }
  return entries.filter(entry => entry.id === id);
}
function orderStatus({ key, title, text }, attachment = null, followup = 0) {
  const id = eventIdFor(key,followup);
  const compare = envelope => {
    if (envelope?.id !== id || typeof envelope.content?.title !== "string" ||
        typeof envelope.content?.text !== "string") throw new Error("Invalid queued envelope");
    if (followup && (envelope.kind!=="platform_task.followup" || envelope.subject?.id!==key ||
        envelope.reply_route?.input?.message_id!==key+":q"+followup || envelope.bound_followup!==true)) return "conflict";
    const refs = envelope.content.attachments ?? [];
    const ref = attachment && attachmentReference(attachment);
    const sameFile = ref ? refs.length === 1 && Object.entries(ref).every(([field, value]) => refs[0]?.[field] === value)
      : refs.length === 0;
    return envelope.content.title === title && envelope.content.text === text && sameFile ? "same" : "conflict";
  };

  const recorded = committedEnvelope(id);
  if (recorded !== undefined) return compare(recorded);
  const legacy = legacyEnvelopes("queue.json", id);
  // The connector claims the legacy array by renaming it before committing.
  for (const name of claimedLegacyQueues()) {
    for (const envelope of legacyEnvelopes(name, id)) legacy.push(envelope);
  }
  const current = readQueueJson("queue", id + ".json");
  // A pending file can disappear between reads, but only after the commit.
  const consumed = committedEnvelope(id);
  if (consumed !== undefined) return compare(consumed);
  if (current !== undefined) legacy.push(current);
  if (!legacy.length) return "missing";
  return legacy.map(compare).includes("conflict") ? "conflict" : "same";
}
function queueTextAttachment({ key, title, text }, attachment) {
  storeTextAttachment(queue, key, attachment);
  const temp = mkdtempSync(resolve(queue, ".submit-"));
  try {
    const spec = resolve(temp, "order.json");
    writeFileSync(spec, JSON.stringify({ taskId: key, title, text, attachment: attachmentReference(attachment) }),
      { mode: 0o600 });
    return spawnSync(process.execPath, [submit, "--state", queue, "--file", spec], { timeout: 3_000, stdio: "ignore" });
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function queueFollowup(key, sequence, title, text) {
  const temp=mkdtempSync(resolve(queue,".followup-"));
  try {
    const name=resolve(temp,"event.json");
    writeFileSync(name,JSON.stringify({taskId:key,followup:sequence,title,text,boundFollowup:true}),{mode:0o600});
    return spawnSync(process.execPath,[submit,"--state",queue,"--file",name],{timeout:3000,stdio:"ignore"});
  } finally { rmSync(temp,{recursive:true,force:true}); }
}

function followupBase(key,input) {
  const fields=["seq","baseSeq","taskId","round","reportId","text"];
  if (!isObject(input) || Object.keys(input).length!==fields.length || !fields.every(field=>Object.hasOwn(input,field)) ||
      !followupNumber(input.seq) || !Number.isInteger(input.baseSeq) || input.baseSeq<0 ||
      input.baseSeq>=input.seq || !nativeTaskId(input.taskId) || !nativeSequence(input.round) ||
      !nativeSequence(input.reportId) || typeof input.text!=="string" || !input.text.trim() ||
      input.text.length>6000 || !input.text.isWellFormed() || input.text.includes("\0")) return null;
  readRoundResult ??= prepareRoundResult(native);
  const original=readRoundResult(eventIdFor(key));
  const base=input.baseSeq ? readRoundResult(eventIdFor(key,input.baseSeq)) : original;
  if (original.state!=="result" || original.taskId!==input.taskId || base.state!=="result" ||
      base.taskId!==input.taskId || base.round!==input.round || base.reportId!==input.reportId) return false;
  return {key,title:"续接原工单 "+input.taskId,text:input.text};
}

const bridge=createServer(async (request, response) => {
  try {
    if (!authorized(request)) return send(response, 401, { error: "Unauthorized" });
    const route = new URL(request.url, "http://localhost").pathname;
    const order = /^\/work-orders\/([^/]+)$/.exec(route);
    if (route === "/health" && request.method === "GET") {
      const ready = await connectorReady();
      return send(response, ready ? 200 : 503, { ready, binding });
    }
    if (request.headers["x-dep-binding"] !== binding)
      return send(response, 409, { error: "Runtime binding changed; reconciliation required" });
    const withAttachment = route === "/work-orders/text-attachment";
    if ((route === "/work-orders" || withAttachment) && request.method === "POST") {
      let input;
      try { input = await readInput(request); }
      catch (error) {
        if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
        return send(response, 400, { error: "Invalid work order" });
      }
      const { key, title, text } = input ?? {};
      if (typeof key !== "string" || !eventKey.test(key) || typeof title !== "string" || typeof text !== "string"
          || !title.trim() || !text.trim() || title.length > 200 || text.length > 6_000) {
        return send(response, 400, { error: "Invalid work order" });
      }
      const attachment = withAttachment ? parseTextAttachment(input.attachment) : null;
      if (withAttachment ? !attachment : input.attachment !== undefined) {
        return send(response, 400, { error: "Invalid text attachment" });
      }
      if (!await connectorReady()) return send(response, 503, { ready: false });
      let status = orderStatus(input, attachment);
      if (status === "missing") {
        const result = attachment ? queueTextAttachment(input, attachment) :
          spawnSync(process.execPath, [submit, "--state", queue, "--task", key,
            "--title", title, "--text", text], { timeout: 3_000, stdio: "ignore" });
        if (result.error || result.status !== 0) return send(response, 502, { error: "Queue submission failed" });
        // A zero exit can also mean the submitter skipped an already-queued ID.
        status = orderStatus(input, attachment);
      }
      if (status === "conflict") return send(response, 409, { error: "Event payload conflict" });
      if (status !== "same") return send(response, 503, { error: "Queue submission unconfirmed" });
      if (attachment) ensureTextAttachment(queue, key, attachment);
      return send(response, 202, { queued: true, binding, key,
        ...(attachment ? { attachmentDigest: attachment.digest } : {}) });
    }
    const stop=/^\/work-order-stop\/([^/]+)$/.exec(route);
    if(stop && eventKey.test(stop[1]) && ["GET","POST"].includes(request.method)){
      const key=stop[1];
      if (!nativePolicyReady(queue,stopMarker)) return send(response,412,{error:"Bound stop capability unavailable"});
      if (request.method==="POST") {
        let input;
        try{input=await readInput(request);}
        catch(error){
          if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
          return send(response,400,{error:"Invalid stop request"});
        }
        if(!isObject(input) || Object.keys(input).length) return send(response,400,{error:"Stop target comes from the original work order"});
      }
      const saved=readBoundStopStatus(queue,key,binding);
      if(saved) return send(response,200,{binding,key,state:saved});
      stoppableTask ??= native.prepare(`
        SELECT r.task_id AS taskId,r.round,r.ended_at_ms AS endedAt,r.outcome,t.round AS currentRound
        FROM task_rounds r JOIN tasks t ON t.id=r.task_id WHERE r.origin_source='dep' AND r.origin_event=? LIMIT 2
      `);
      const rows=stoppableTask.all(eventIdFor(key));
      if(rows.length!==1) return send(response,404,{error:"Original native task not identified"});
      const [slot]=rows;
      if(slot.currentRound!==slot.round) return send(response,200,{binding,key,state:"wrong-round"});
      if(slot.endedAt!==null) return send(response,200,{binding,key,state:slot.outcome==="stopped"?"observed-stopped":"already-ended"});
      if(request.method==="GET") return send(response,200,{binding,key,state:"idle"});
      if(!registerBoundStop(queue,{key,binding,taskId:slot.taskId,round:slot.round})) return send(response,409,{error:"Conflicting original stop"});
      return send(response,200,{binding,key,state:"requested"});
    }
    const followup = /^\/work-order-followups\/([^/]+)(?:\/([1-9][0-9]?))?$/.exec(route);
    if (followup && eventKey.test(followup[1])) {
      const [,key,rawSeq]=followup;
      if (!rawSeq && request.method==="POST") {
        if (!nativePolicyReady(queue)) return send(response,412,{error:"Bound follow-up capability unavailable"});
        let input;
        try { input=await readInput(request); }
        catch (error) {
          if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
          return send(response,400,{error:"Invalid follow-up payload"});
        }
        const source=followupBase(key,input);
        if (source===null) return send(response,400,{error:"Invalid follow-up input"});
        if (source===false) return send(response,409,{error:"Original report changed"});
        if (!recordRouteGuard(queue,eventIdFor(key,input.seq),input)) return send(response,409,{error:"Native route guard conflicts"});
        let status=orderStatus(source,null,input.seq);
        if (status==="same") return send(response,202,{binding,key,seq:input.seq,queued:true});
        if (status==="conflict") return send(response,409,{error:"Follow-up already recorded with different content"});
        if (!await connectorReady()) return send(response,503,{ready:false});
        latestRound ??= native.prepare("SELECT MAX(round) AS n FROM task_rounds WHERE task_id=?");
        if (latestRound.get(input.taskId).n!==input.round) return send(response,409,{error:"Native round changed"});
        const result=queueFollowup(key,input.seq,source.title,source.text);
        if (result.error || result.status!==0) return send(response,502,{error:"Follow-up queue submission failed"});
        status=orderStatus(source,null,input.seq);
        if (status==="conflict") return send(response,409,{error:"Follow-up delivery conflict"});
        if (status!=="same") return send(response,503,{error:"Follow-up unconfirmed"});
        return send(response,202,{binding,key,seq:input.seq,queued:true});
      }
      const seq=Number(rawSeq);
      if (followupNumber(seq) && request.method==="GET") {
        readRoundResult ??= prepareRoundResult(native);
        return send(response,200,{binding,key,seq,result:readRoundResult(eventIdFor(key,seq),{includeIdentity:true})});
      }
    }
    const output = /^\/work-order-artifacts\/([^/]+)(?:\/([a-f0-9]{64}))?$/.exec(route);
    if (output && request.method === "GET" && eventKey.test(output[1])) {
      const [,key,id] = output;
      if (!outputReader) return send(response,404,{ error:"No published output" });
      readRoundResult ??= prepareRoundResult(native);
      const report=readRoundResult(eventIdFor(key));
      if (report.state!=="result") return send(response,404,{ error:"No published output" });
      return send(response,200,{ binding,key,
        report:{ taskId:report.taskId,round:report.round,reportId:report.reportId },
        files:outputReader.forReport(report,id) });
    }
    const result = /^\/work-order-results\/([^/]+)$/.exec(route);
    if (result && request.method === "GET" && eventKey.test(result[1])) {
      const key = result[1];
      readRoundResult ??= prepareRoundResult(native);
      return send(response, 200, { binding, key, result: readRoundResult(eventIdFor(key)) });
    }
    if (order && request.method === "GET" && eventKey.test(order[1])) {
      const key = order[1];
      const orders = findOrders.all("dep", eventIdFor(key));
      const state = connectorState();
      const delivered = Object.values(state.deliveries || {}).filter(item => item.messageId === key + ":a1");
      return send(response, 200, { binding, key, orders, delivered });
    }
    send(response, 404, { error: "Unknown route" });
  } catch {
    send(response, 503, { error: "Vika bridge request unavailable" });
  }
});
bridge.once("close",()=>outputReader?.close());
const listenHost = process.env.DEP_BRIDGE_LISTEN_HOST ?? "127.0.0.1";
if (listenHost === "0.0.0.0" || listenHost === "::") {
  throw new Error("DEP_BRIDGE_LISTEN_HOST must not be a wildcard address (0.0.0.0 / ::): wildcard binding is not accepted. Set it to the specific address of the private container network interface.");
}
bridge.listen(port, listenHost, () => {
  const bound = bridge.address();
  console.log(`dep bridge listening on ${bound.address}:${bound.port}`);
});
