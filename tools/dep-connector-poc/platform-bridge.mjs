import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { prepareRoundResult } from "./round-result.mjs";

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
const eventIdFor = key => "dep-task-" + key + "-a1";
const submit = fileURLToPath(new URL("./submit.mjs", import.meta.url));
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
function connectorState() {
  try { return JSON.parse(readFileSync(resolve(queue, "state.json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return { events: {}, deliveries: {} }; throw error; }
}
function existingEnvelope(key) {
  const id = eventIdFor(key);
  const recorded = connectorState().events?.[id]?.envelope;
  if (recorded) return recorded;
  try { return JSON.parse(readFileSync(resolve(queue, "queue", id + ".json"), "utf8")); }
  catch (error) {
    // Consumption commits state before removing the queue file; re-read to close the race.
    if (error.code === "ENOENT") return connectorState().events?.[id]?.envelope || null;
    throw error;
  }
}
createServer(async (request, response) => {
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
    if (route === "/work-orders" && request.method === "POST") {
      const { key, title, text } = await readInput(request);
      if (typeof key !== "string" || !eventKey.test(key) || typeof title !== "string" || typeof text !== "string"
          || !title.trim() || !text.trim() || title.length > 200 || text.length > 6_000) {
        return send(response, 400, { error: "Invalid work order" });
      }
      if (!await connectorReady()) return send(response, 503, { ready: false });
      const old = existingEnvelope(key);
      if (old && (old.content?.title !== title || old.content?.text !== text))
        return send(response, 409, { error: "Event payload conflict" });
      if (!old) {
        const result = spawnSync(process.execPath, [submit, "--state", queue, "--task", key,
          "--title", title, "--text", text], { timeout: 3_000, stdio: "ignore" });
        if (result.error || result.status !== 0) return send(response, 502, { error: "Queue submission failed" });
      }
      return send(response, 202, { queued: true, binding, key });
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
  } catch (error) {
    send(response, error instanceof SyntaxError || error instanceof RangeError ? 400 : 503,
      { error: "Vika bridge request unavailable" });
  }
}).listen(port, "127.0.0.1");
