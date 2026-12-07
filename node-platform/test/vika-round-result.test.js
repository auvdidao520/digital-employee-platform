import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readVikaRoundResult } from "../src/vika-work-order.js";
import { prepareRoundResult } from "../../tools/dep-connector-poc/round-result.mjs";

function fixture(t, path = ":memory:") {
  const db = new DatabaseSync(path);
  // The older bridge route still prepares its own aggregate query at startup.
  db.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY, draft TEXT, status TEXT, summary TEXT, question TEXT, runtime TEXT, origin_source TEXT, origin_event TEXT, created_at_ms INTEGER)");
  t.after(() => db.close());
  // Minimal schema from the pinned Vika daemon, including cumulative task text
  // that remains in place when a later round has no result of its own.
  db.exec(`
    CREATE TABLE task_rounds (
      task_id TEXT, round INTEGER, origin_source TEXT, origin_event TEXT,
      ended_at_ms INTEGER, outcome TEXT, PRIMARY KEY (task_id, round)
    );
    CREATE TABLE task_reports (
      id INTEGER PRIMARY KEY, task_id TEXT, round INTEGER, state TEXT,
      summary TEXT NOT NULL, draft TEXT NOT NULL
    );
    CREATE TABLE task_report_deliveries (
      report_id INTEGER PRIMARY KEY, while_working INTEGER, settled_by TEXT
    );
    INSERT INTO tasks (id, draft) VALUES ('t1', '第一轮的草稿');
  `);
  const putRound = db.prepare("INSERT INTO task_rounds VALUES (?, ?, ?, ?, ?, ?)");
  const putReport = db.prepare("INSERT INTO task_reports VALUES (?, ?, ?, ?, ?, ?)");
  const select = db.prepare("INSERT INTO task_report_deliveries VALUES (?, ?, ?)");
  return { db, read: prepareRoundResult(db),
    round: (number, event, outcome = "done", task = "t1", source = "dep") =>
      putRound.run(task, number, source, event, outcome === null ? null : 1, outcome),
    report: (id, round, draft, state = "done", summary = "") =>
      putReport.run(id, "t1", round, state, summary, draft),
    select: (id, working = 0, settled = null) => select.run(id, working, settled)
  };
}

test("binds result to the event's round, never to the aggregate draft or text equality", t => {
  const f = fixture(t);
  f.round(1, "first");
  f.report(1, 1, "第一轮的草稿");
  f.select(1);
  f.round(2, "second");
  f.report(2, 2, "");
  f.select(2);
  f.round(3, "third");
  f.report(3, 3, "第一轮的草稿");
  f.select(3);
  assert.deepEqual(f.read("first"), { state: "result", taskId: "t1", round: 1,
    reportId: 1, summary: "", draft: "第一轮的草稿" });
  assert.deepEqual(f.read("second"), { state: "no-result", taskId: "t1", round: 2, reportId: 2 });
  assert.deepEqual(f.read("third"), { state: "result", taskId: "t1", round: 3,
    reportId: 3, summary: "", draft: "第一轮的草稿" });
});

test("only reads selected final reports, never progress, catch-up or handed-back reports", t => {
  const f = fixture(t);
  f.round(1, "attempt", null);
  f.report(1, 1, "progress", "progress");
  f.select(1);
  f.report(2, 1, "catch-up");
  f.select(2, 1);
  f.report(3, 1, "handed back");
  f.select(3, 0, "handed_back");
  f.report(4, 1, "not selected");
  assert.deepEqual(f.read("attempt"), { state: "in-progress" });
  f.db.exec("UPDATE task_rounds SET ended_at_ms = 1, outcome = 'done'");
  assert.deepEqual(f.read("attempt"), { state: "awaiting-report" });
  f.report(5, 1, "", "done", "仅摘要");
  f.select(5);
  assert.deepEqual(f.read("attempt"), { state: "result", taskId: "t1", round: 1,
    reportId: 5, summary: "仅摘要", draft: "" });
  f.db.exec("UPDATE task_rounds SET outcome = 'handed_back'");
  assert.deepEqual(f.read("attempt"), { state: "handed-back" });
});

test("fails closed on ambiguous rounds or competing final reports", t => {
  const f = fixture(t);
  f.round(1, "duplicate", "done", "t2", "feishu");
  assert.deepEqual(f.read("duplicate"), { state: "not-observed" });
  f.round(1, "duplicate");
  f.report(1, 1, "A"); f.select(1);
  assert.equal(f.read("duplicate").state, "result");
  f.report(2, 1, "B"); f.select(2);
  assert.deepEqual(f.read("duplicate"), { state: "ambiguous" });
  f.db.exec("DELETE FROM task_report_deliveries WHERE report_id = 2");
  f.round(1, "duplicate", "done", "t3");
  assert.deepEqual(f.read("duplicate"), { state: "ambiguous" });
});

test("bridge HTTP returns only the matching round and requires its own binding", async t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-round-result-"));
  const f = fixture(t, join(dir, "superagent.sqlite3"));
  const key = "1-aabbccdd-1122-3344-5566-778899aabbcc";
  f.round(1, "earlier");
  f.report(1, 1, "old");
  f.select(1);
  f.round(2, "dep-task-" + key + "-a1");
  f.report(2, 2, "new");
  f.select(2);
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const port = free.address().port;
  await new Promise(resolve => free.close(resolve));
  const token = "fixture-only-bridge-token-xxxxxxxx";
  const entry = fileURLToPath(new URL("../../tools/dep-connector-poc/platform-bridge.mjs", import.meta.url));
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, DEP_RUNTIME_DATA: dir, DEP_BRIDGE_PORT: String(port), DEP_BRIDGE_TOKEN: token },
    stdio: ["ignore", "ignore", "pipe"]
  });
  let err = "";
  child.stderr.on("data", chunk => { err += chunk; });
  const closed = once(child, "close");
  t.after(async () => {
    child.kill();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + port + "/work-order-results/" + key;
  const request = (headers = {}) => fetch(url, { headers, signal: AbortSignal.timeout(1000) });
  let r;
  for (let i = 0; i < 50; i++) {
    r = await request().catch(() => null);
    if (r || child.exitCode !== null) break;
    await delay(20);
  }
  assert.equal(r?.status, 401, err);
  await r.body.cancel();
  const authorized = { Authorization: "Bearer " + token };
  r = await request({ ...authorized, "x-dep-binding": "wrong" });
  assert.equal(r.status, 409);
  await r.body.cancel();
  const { readFileSync } = await import("node:fs");
  const binding = readFileSync(join(dir, ".dep-binding-id"), "utf8");
  r = await request({ ...authorized, "x-dep-binding": binding });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { binding, key,
    result: { state: "result", taskId: "t1", round: 2, reportId: 2, summary: "", draft: "new" } });
  assert.deepEqual(await readVikaRoundResult({ port, token, expectedBinding: binding }, key),
    { state: "result", taskId: "t1", round: 2, reportId: 2, summary: "", draft: "new" });
});
