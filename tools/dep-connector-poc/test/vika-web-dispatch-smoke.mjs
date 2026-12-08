import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { passwordRecord } from "../../../node-platform/src/auth.js";
import { createPlatformServer } from "../../../node-platform/src/server.js";
import { openStore } from "../../../node-platform/src/store.js";
import { readVikaRoundResult } from "../../../node-platform/src/vika-work-order.js";
import { withVikaFixture } from "./vika-instance-fixture.mjs";

// Only the provider CLI protocol is simulated. Actual Vika tools create and
// report the work order. The fixture never calls a model API or sends chat.
const modelSource = ({ upstream }) => `
import { createInterface } from "node:readline";
import { actionEndpoint, callTool } from ${JSON.stringify(pathToFileURL(join(upstream,"packages/daemon/src/actions/client.mjs")).href)};
const emit = obj => console.log(JSON.stringify(obj));
const tool = (name, input) => callTool(actionEndpoint("test-fixture"), name, input, { signal: AbortSignal.timeout(5000) });
if (process.argv[2] === "exec") {
  const markers = [...new Set(process.argv.at(-1).match(/DEP-FIXTURE-[a-f0-9]{24}/g) ?? [])];
  if (markers.length !== 1) throw Error("Expected one fixture marker");
  await tool("task_report", { state: "done", summary: "checked", draft: "worker result: " + markers[0] });
  emit({ type: "thread.started", thread_id: "fixture-worker" });
  emit({ type: "item.completed", item: { type: "agent_message", text: "done" } });
  emit({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
} else {
  let seq = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    const req = JSON.parse(line);
    if (req.id == null) continue;
    if (req.method === "turn/start" || req.method === "turn/steer") {
      const newTurn = req.method === "turn/start", id = "test-turn-" + ++seq;
      emit({ id: req.id, result: {} });
      if (newTurn) emit({ method: "turn/started", params: { turn: { id } } });
      const prompt = req.params.input.map(part => part.text ?? "").join("");
      if (!prompt.includes("[task report]") && prompt.includes("DEP-FIXTURE-")) {
        const events = [...prompt.matchAll(/ event=(dep-task-\\S+-a1)(?=\\s|$)/g)];
        if (events.length !== 1) throw Error("Expected one source event");
        await tool("task_create", { trigger_ids: [events[0][1]], title: "Synthetic order" });
      }
      if (newTurn) emit({ method: "turn/completed", params: { turn: { id, status: "completed" } } });
    } else {
      const result = req.method === "thread/start" || req.method === "thread/resume"
        ? { thread: { id: "fixture-thread" } } : req.method === "model/list" ? { data: [] } : {};
      emit({ id: req.id, result });
    }
  }
}
`;

async function sendOrder(origin, account, store) {
  let cookie;
  const http = (path, values) => fetch(origin + path, {
    method: values ? "POST" : "GET", body: values ? new URLSearchParams(values) : undefined,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(values ? { Origin: origin } : {}) },
    redirect: "manual", signal: AbortSignal.timeout(8000),
  });
  const login = await http("/login", { username: account.username, password: account.password });
  assert.equal(login.status, 303);
  cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(/^dep_node_session_\d+=[\w-]{43}$/.test(cookie ?? ""), "Session cookie missing");
  const page = await http("/conversations");
  assert.equal(page.status, 200);
  const requestId = /name="requestId" value="([^"]+)"/.exec(await page.text())?.[1];
  assert.ok(requestId, "Own dispatch form missing");
  const instruction = "DEP-FIXTURE-" + randomBytes(12).toString("hex");
  const response = await http("/conversations", { memberId: account.memberId, requestId, instruction });
  assert.equal(response.status, 303);
  const anchor = /^\/conversations#(dispatch-[\w-]{43})$/.exec(response.headers.get("location") ?? "")?.[1];
  assert.ok(anchor, "Public dispatch anchor missing");
  const attempt = store.reservedDispatchForAnchor(account.spaceId, anchor);
  assert.ok(attempt?.accepted, "Confirmed dispatch must be on its owner's ledger");
  return { ...account, attempt, anchor, instruction, http };
}

async function verifiedResult(order) {
  const { config, attempt } = order;
  for (let i = 0; i < 100; i++) {
    const report = await readVikaRoundResult(config, attempt.attemptKey);
    if (report.state === "result") return report;
    assert.ok(["not-observed", "in-progress", "awaiting-report"].includes(report.state), report.state);
    await delay(250);
  }
  assert.fail("No completed report from " + order.username);
}

async function verifyOwnedPage(order, other, store) {
  const native = await verifiedResult(order);
  assert.equal(native.taskId, "t1");
  assert.equal(native.round, 1);
  assert.equal(native.draft, "worker result: " + order.instruction);
  assert.deepEqual(await readVikaRoundResult(order.config, other.attempt.attemptKey), { state: "not-observed" });
  const refreshed = await order.http("/tasks/refresh-report", { anchor: order.anchor });
  assert.equal(refreshed.status, 303);
  const path = "/tasks/detail?anchor=" + order.anchor;
  assert.equal(refreshed.headers.get("location"), path);
  const saved = store.dispatchResultForSpace(order.spaceId, order.attempt.id);
  const { state, ...expected } = native;
  assert.ok(saved, "Verified report was not persisted");
  assert.deepEqual({ ...saved }, expected);
  const detail = await order.http(path);
  assert.equal(detail.status, 200);
  const body = await detail.text();
  assert.ok(body.includes(native.draft));
  assert.ok(!body.includes(other.instruction));
  assert.equal((await order.http("/tasks/detail?anchor=" + other.anchor)).status, 404);
  assert.equal((await order.http("/tasks/refresh-report", { anchor: other.anchor })).status, 404);
}

assert.ok(process.argv[2], "Pass the pinned upstream superagent checkout");
await withVikaFixture(resolve(process.argv[2]), async ({ root, instance }) => {
  const first = await instance("alpha", modelSource), second = await instance("bravo", modelSource);
  const store = openStore(join(root, "platform.sqlite"));
  let server;
  try {
    const accounts = await Promise.all([first, second].map(async (target, index) => {
      const username = "owner." + target.id, password = randomBytes(18).toString("hex");
      return { username, password, target, record: await passwordRecord(password), index };
    }));
    for (const account of accounts) {
      const { target, username, record, index } = account;
      const bindingKey = "fixture-" + target.id;
      assert.equal(store.createAccount(username, target.id, record), true);
      assert.equal(store.registerMember(username, "employee", target.id, bindingKey), true);
      const spaceId = index + 1, memberId = index + 1;
      Object.assign(account, { spaceId, memberId, config: { spaceId, memberId, generation: 1, bindingKey,
        port: target.bridgePort, expectedBinding: target.binding, token: target.token } });
    }
    server = createPlatformServer(store, accounts.map(account => account.config));
    await once(server.listen(0, "127.0.0.1"), "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const [a, b] = await Promise.all(accounts.map(account => sendOrder(origin, account, store)));
    assert.notEqual(a.anchor, b.anchor);
    await Promise.all([verifyOwnedPage(a, b, store), verifyOwnedPage(b, a, store)]);
  } finally {
    if (server?.listening) await new Promise(r => { server.close(r); server.closeAllConnections(); });
    store.close();
  }
});
console.log("Two native Vika reports matched the original web attempts and remained private to their respective accounts.");
