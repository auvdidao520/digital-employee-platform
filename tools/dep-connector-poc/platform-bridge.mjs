import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const queue = "/runtime/data/dep-state";
const engineUrl = "http://127.0.0.1:18497";
const native = new DatabaseSync("/runtime/data/superagent.sqlite3", { readOnly: true });
const findOrders = native.prepare(
  "SELECT id, status, summary, question, draft, runtime FROM tasks WHERE origin_source = ? AND origin_event = ? ORDER BY created_at_ms, id"
);
const submit = fileURLToPath(new URL("./submit.mjs", import.meta.url));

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

// 环回接口供同一 Docker 网络命名空间内的平台调用；原生数据库仅用于只读核对。
createServer(async (request, response) => {
  try {
    const route = new URL(request.url, "http://localhost").pathname;
    const order = /^\/work-orders\/(\d+)$/.exec(route);
    if (route === "/health" && request.method === "GET") {
      const ready = await connectorReady();
      return send(response, ready ? 200 : 503, { ready });
    }
    if (route === "/work-orders" && request.method === "POST") {
      const { id, title, text } = await readInput(request);
      if (!Number.isSafeInteger(id) || id < 1 || typeof title !== "string" || typeof text !== "string"
          || !title.trim() || !text.trim() || title.length > 200 || text.length > 6_000) {
        return send(response, 400, { error: "Invalid work order" });
      }
      if (!await connectorReady()) return send(response, 503, { ready: false });
      const result = spawnSync(process.execPath, [submit, "--state", queue, "--task", String(id),
        "--title", title, "--text", text], { timeout: 3_000, stdio: "ignore" });
      if (result.error || result.status !== 0) return send(response, 502, { error: "Queue submission failed" });
      return send(response, 202, { queued: true });
    }
    if (order && request.method === "GET") {
      const eventId = "dep-task-" + order[1] + "-a1";
      const orders = findOrders.all("dep", eventId);
      let delivered = [];
      try {
        const state = JSON.parse(readFileSync(queue + "/state.json", "utf8"));
        delivered = Object.values(state.deliveries || {}).filter(item => item.messageId === order[1] + ":a1");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      return send(response, 200, { orders, delivered });
    }
    send(response, 404, { error: "Unknown route" });
  } catch {
    send(response, 503, { error: "Vika bridge unavailable" });
  }
}).listen(18498, "127.0.0.1");
