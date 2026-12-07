import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../src/store.js";
import { dispatchAnchor } from "../src/dispatch-anchors.js";

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "dep-dispatch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test.sqlite");
  const store = openStore(file);
  try {
    for (const owner of ["product.a", "product.b"]) {
      assert.equal(store.createAccount(owner, owner, { salt: Buffer.alloc(16), hash: Buffer.alloc(32) }), true);
    }
    assert.equal(store.registerMember("product.a", "employee", "Alpha", "alpha"), true);
    assert.equal(store.registerMember("product.a", "employee", "Bravo", "bravo"), true);
    assert.equal(store.registerMember("product.b", "employee", "Cross", "cross"), true);
    assert.equal(store.registerMember("product.a", "leader", "Leader", "leader"), true);
  } finally { store.close(); }
  return file;
}

const input = (memberId, requestId = randomUUID()) =>
  ({ memberId, requestId, title: "整理反馈", instruction: "只处理这次的反馈。" });

test("new dispatch intents bind only to employees of the authenticated space", async t => {
  const file = await setup(t), s = openStore(file);
  try {
    const a = input(1), b = input(2);
    for (const attempt of [input(3), input(4), input(99)]) {
      assert.deepEqual(s.recordDispatchIntent(1, attempt), { state: "target-unavailable" });
    }
    const one = s.recordDispatchIntent(1, a);
    const two = s.recordDispatchIntent(1, b);
    const other = s.recordDispatchIntent(2, input(3, a.requestId));
    assert.equal(one.state, "recorded");
    assert.equal(two.state, "recorded");
    assert.equal(other.state, "recorded");
    assert.notEqual(one.intent.attemptKey, two.intent.attemptKey);
    assert.notEqual(one.intent.attemptKey, other.intent.attemptKey);
    assert.equal(one.intent.bindingGeneration, 1);
    assert.equal(s.dispatchIntentForSpace(2, one.intent.id), null);
    assert.deepEqual(s.dispatchIntentForSpace(1, one.intent.id), one.intent);
    assert.throws(() => s.recordDispatchIntent(1, { ...a, requestId: a.requestId + "\n" }), TypeError);
    assert.throws(() => s.recordDispatchIntent(1, { ...a, instruction: " " }), TypeError);
  } finally { s.close(); }
});

test("retry survives restart and cannot silently move an old attempt to a new binding", async t => {
  const file = await setup(t), a = input(1);
  const s = openStore(file);
  const first = s.recordDispatchIntent(1, a).intent;
  s.close();
  const db = new DatabaseSync(file);
  try {
    db.exec("UPDATE vika_bindings SET state = 'archived' WHERE member_id = 1");
    db.exec("INSERT INTO vika_bindings VALUES (1, 2, 'replacement', 'pending_verification')");
    assert.throws(() => db.exec(`INSERT INTO dispatch_intents(space_id,member_id,binding_generation,request_id,attempt_nonce,title,instruction)
      VALUES (2,1,1,'scope','bad','title','instruction')`), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.exec(`INSERT INTO dispatch_intents(space_id,member_id,binding_generation,request_id,attempt_nonce,title,instruction)
      VALUES (1,1,99,'generation','bad-generation','title','instruction')`), /FOREIGN KEY constraint failed/);
  } finally { db.close(); }
  const reopened = openStore(file);
  try {
    assert.deepEqual(reopened.recordDispatchIntent(1, a), { state: "already-recorded", intent: first });
    assert.deepEqual(reopened.recordDispatchIntent(1, { ...a, memberId: 2 }), { state: "request-conflict" });
    assert.deepEqual(reopened.recordDispatchIntent(1, { ...a, instruction: "改成别的。" }), { state: "request-conflict" });
    const inspect = new DatabaseSync(file, { readOnly: true });
    try {
      assert.deepEqual(inspect.prepare("SELECT member_id, binding_generation, title, instruction FROM dispatch_intents")
        .all().map(Object.values), [[1, 1, a.title, a.instruction]]);
      assert.deepEqual(reopened.dispatchIntentForSpace(1, first.id), first);
    } finally { inspect.close(); }
    const next = reopened.recordDispatchIntent(1, input(1)).intent;
    assert.equal(next.bindingGeneration, 2);
    assert.notEqual(next.attemptKey, first.attemptKey);
    assert.equal(reopened.dispatchIntentForSpace(1, first.id).bindingGeneration, 1);
  } finally { reopened.close(); }
});

test("v3 database gains the dispatch ledger and retains the roster", async t => {
  const file = await setup(t);
  const legacy = new DatabaseSync(file);
  try {
    legacy.exec(`
      DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; DROP TABLE team_admin_audit; DROP TABLE team_expansion_reviewers; DROP TABLE team_expansion_requests; DROP TABLE team_employee_quotas; DROP TABLE dispatch_attachments; DROP TABLE dispatch_destinations; DROP TABLE dispatch_results; DROP TABLE dispatch_acceptances; DROP TABLE dispatch_intents;
      DROP INDEX team_members_space;
      CREATE INDEX team_members_space ON team_members (space_id, id);
      PRAGMA user_version = 3;
    `);
  } finally { legacy.close(); }
  const store = openStore(file);
  try {
    assert.deepEqual(store.membersForSpace(1).map(row => row.name), ["Leader", "Alpha", "Bravo"]);
    assert.deepEqual(store.membersForSpace(2).map(row => row.name), ["Cross"]);
    assert.equal(store.recordDispatchIntent(1, input(1)).state, "recorded");
  } finally { store.close(); }
  const migrated = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(migrated.prepare("PRAGMA user_version").get().user_version, 24);
    assert.deepEqual(migrated.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(migrated.prepare("SELECT DISTINCT state FROM vika_bindings").all().map(row => row.state),
      ["pending_verification"]);
  } finally { migrated.close(); }
});

test("queued receipt and private report are scoped to the exact original attempt", async t => {
  const file = await setup(t);
  const markerA = randomUUID(), markerB = randomUUID();
  const finalReport = draft => ({ state: "result", taskId: "t1", round: 1, reportId: 1, summary: "完成", draft });
  const reportA = finalReport("甲区的完整结果"), reportB = finalReport("乙区的完整结果");
  const byIntent = (intent, bridgeBinding) => ({
    intentId: intent.id, bindingGeneration: intent.bindingGeneration, attemptKey: intent.attemptKey, bridgeBinding
  });
  const s = openStore(file);
  let a, b;
  try {
    a = byIntent(s.recordDispatchIntent(1, input(1)).intent, markerA);
    b = byIntent(s.recordDispatchIntent(2, input(3)).intent, markerB);
    assert.equal(s.recordDispatchResult(1, a, reportA), "not-accepted");
    assert.equal(s.recordDispatchAcceptance(2, a), "attempt-unavailable");
    assert.equal(s.recordDispatchAcceptance(1, { ...a, bindingGeneration: 2 }), "attempt-unavailable");
    assert.equal(s.recordDispatchAcceptance(1, { ...a, attemptKey: b.attemptKey }), "attempt-unavailable");
    assert.equal(s.recordDispatchAcceptance(1, { ...a, bridgeBinding: markerA + "\n" }), "invalid-evidence");
    assert.equal(s.recordDispatchAcceptance(1, a), "recorded");
    assert.equal(s.recordDispatchAcceptance(2, b), "recorded");
    assert.equal(s.recordDispatchAcceptance(1, { ...a, bridgeBinding: markerB }), "evidence-conflict");
    assert.deepEqual(s.dispatchDraftsForSpace(1), []);
    assert.equal(s.dispatchResultForSpace(1, a.intentId), null);
    assert.equal(s.recordDispatchResult(2, a, reportA), "attempt-unavailable");
    assert.equal(s.recordDispatchResult(1, { ...a, bridgeBinding: markerB }, reportA), "evidence-conflict");
    for (const report of [
      { ...reportA, state: "awaiting-report" }, { ...reportA, state: "no-result" },
      { ...reportA, taskId: "t1\n" }, { ...reportA, reportId: 0 },
      { ...reportA, draft: "字".repeat(200_000) }, { ...reportA, summary: " ", draft: "" }
    ]) assert.equal(s.recordDispatchResult(1, a, report), "invalid-evidence");
    assert.equal(s.recordDispatchResult(1, a, reportA,()=>false), "authority-revoked");
    assert.equal(s.dispatchResultForSpace(1,a.intentId),null);
    assert.equal(s.recordDispatchTerminalObservation(1,a,"handed-back",1,()=>false),false);
    assert.ok(!s.dispatchTriageForSpace(1,"all",[]).entries.some(row=>row.state==="ended"));
    assert.equal(s.recordDispatchResult(2, b, reportB), "recorded");
  } finally { s.close(); }
  const processFixture = new DatabaseSync(file);
  try {
    processFixture.exec("UPDATE vika_bindings SET state = 'archived' WHERE member_id = 1");
    processFixture.exec("INSERT INTO vika_bindings VALUES (1, 2, 'replacement', 'pending_verification')");
  } finally { processFixture.close(); }
  const reopened = openStore(file);
  try {
    assert.equal(reopened.recordDispatchAcceptance(1, a), "already-recorded");
    const next = byIntent(reopened.recordDispatchIntent(1, input(1)).intent, randomUUID());
    assert.equal(next.bindingGeneration, 2);
    assert.equal(reopened.recordDispatchResult(1, next, reportA), "not-accepted");
    assert.equal(reopened.recordDispatchResult(1, a, reportA), "recorded");
    assert.equal(reopened.recordDispatchResult(1, a, reportA), "already-recorded");
    assert.equal(reopened.recordDispatchResult(1, a, { ...reportA, draft: "不同文本" }), "evidence-conflict");
    assert.equal(reopened.recordDispatchResult(1, a, { ...reportA, round: 2 }), "evidence-conflict");
    const { state: _, ...resultA } = reportA;
    const { state: __, ...resultB } = reportB;
    assert.deepEqual({ ...reopened.dispatchResultForSpace(1, a.intentId) }, resultA);
    assert.deepEqual({ ...reopened.dispatchResultForSpace(2, b.intentId) }, resultB);
    assert.equal(reopened.dispatchResultForSpace(2, a.intentId), null);
    assert.equal(reopened.dispatchResultForSpace(1, next.intentId), null);
    assert.equal(reopened.dispatchDraftsForSpace(1).length, 1);
  } finally { reopened.close(); }
});

test("v4 migration preserves the draft, creates empty evidence, and enforces receipt before report", async t => {
  const file = await setup(t);
  const setupStore = openStore(file);
  const previous = setupStore.recordDispatchIntent(1, input(1)).intent;
  setupStore.close();
  const old = new DatabaseSync(file);
  try { old.exec("DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; DROP TABLE team_admin_audit; DROP TABLE team_expansion_reviewers; DROP TABLE team_expansion_requests; DROP TABLE team_employee_quotas; DROP TABLE dispatch_attachments; DROP TABLE dispatch_destinations; DROP TABLE dispatch_results; DROP TABLE dispatch_acceptances; PRAGMA user_version = 4"); }
  finally { old.close(); }
  const upgraded = openStore(file);
  try {
    assert.deepEqual(upgraded.dispatchIntentForSpace(1, previous.id), previous);
    assert.equal(upgraded.dispatchResultForSpace(1, previous.id), null);
    assert.equal(upgraded.dispatchDraftsForSpace(1).length, 1);
  } finally { upgraded.close(); }
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 24);
    assert.throws(() => db.prepare("INSERT INTO dispatch_results VALUES (?, 't1', 1, 1, 's', 'd')").run(previous.id),
      /FOREIGN KEY constraint failed/);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { db.close(); }
});

test("indexed anchors survive migration, reject other spaces and appear with the same transaction", async t => {
  const file = await setup(t), s = openStore(file);
  let mine, other;
  const destination = randomUUID();
  const reserve = (store, spaceId, memberId, bindingKey) => {
    const { intent } = store.recordDispatchIntent(spaceId, input(memberId), {
      spaceId, memberId, generation: 1, bindingKey, port: 32222, expectedBinding: bindingKey==="alpha" ? destination : randomUUID()
    });
    return { intent, anchor: dispatchAnchor(intent.attemptKey.slice(intent.attemptKey.indexOf("-") + 1)) };
  };
  try {
    mine = reserve(s, 1, 1, "alpha");
    other = reserve(s, 2, 3, "cross");
    assert.deepEqual({ ...s.dispatchStatusesForSpace(1, [mine.anchor, other.anchor]) }, { [mine.anchor]: "unconfirmed" });
  } finally { s.close(); }
  const old = new DatabaseSync(file);
  try { old.exec("DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; PRAGMA user_version = 10"); }
  finally { old.close(); }
  const current = openStore(file);
  try {
    const missing = dispatchAnchor(randomUUID());
    assert.deepEqual({ ...current.dispatchStatusesForSpace(1, [mine.anchor, other.anchor, mine.anchor, missing]) },
      { [mine.anchor]: "unconfirmed" });
    assert.equal(current.taskEvidenceForAnchor(2, mine.anchor), null);
    assert.equal(current.reservedDispatchForAnchor(1, other.anchor), null);
    assert.equal(current.reservedDispatchForAnchor(1, mine.anchor).id, mine.intent.id);
    const proof = { intentId: mine.intent.id, bindingGeneration: 1, attemptKey: mine.intent.attemptKey, bridgeBinding: destination };
    assert.equal(current.recordDispatchAcceptance(1, proof), "recorded");
    assert.deepEqual({ ...current.dispatchStatusesForSpace(1, [mine.anchor]) }, { [mine.anchor]: "accepted" });
    const newAttempt = reserve(current, 1, 2, "bravo");
    assert.equal(current.reservedDispatchForAnchor(1, newAttempt.anchor).id, newAttempt.intent.id);
  } finally { current.close(); }
});
