import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../src/store.js";

function usingDatabase(path, options, callback) {
  const db = new DatabaseSync(path, options);
  try { return callback(db); }
  finally { db.close(); }
}

function fingerprint(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function snapshot(path) {
  return usingDatabase(path, { readOnly: true }, db => ({
    version: db.prepare("PRAGMA user_version").get().user_version,
    integrity: db.prepare("PRAGMA quick_check").all().map(Object.values),
    foreignKeys: db.prepare("PRAGMA foreign_key_check").all(),
    tables: db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name),
    intentColumns: db.prepare("PRAGMA table_info(dispatch_intents)").all().map(row => row.name),
    owners: db.prepare("SELECT s.id,a.username FROM spaces s JOIN accounts a ON a.id=s.owner_id ORDER BY s.id").all(),
    evidence: db.prepare(`
      SELECT i.id,i.space_id,i.member_id,i.title,k.anchor,r.task_id,v.decision
      FROM dispatch_intents i JOIN dispatch_public_anchors k ON k.intent_id=i.id
      LEFT JOIN dispatch_results r ON r.intent_id=i.id
      LEFT JOIN task_owner_reviews v ON v.intent_id=i.id ORDER BY i.id
    `).all()
  }));
}

test("offline SQLite rehearsal from v13 to the current schema: success, future version, partial migration and rollback", t => {
  const dir = mkdtempSync(join(tmpdir(), "dep-migration-rehearsal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, "immutable-synthetic-v13.sqlite");
  const working = join(dir, "working.sqlite");
  const future = join(dir, "future.sqlite");
  const interrupted = join(dir, "interrupted.sqlite");
  usingDatabase(original, {}, db => db.exec("PRAGMA journal_mode=DELETE"));
  const store = openStore(original);
  try {
    for (const [index, username] of ["owner.alpha", "owner.bravo"].entries()) {
      const spaceId = index + 1;
      assert.ok(store.createAccount(username, username, { salt: randomBytes(16), hash: randomBytes(64) }));
      assert.ok(store.registerMember(username, "employee", "Same employee name", "migration-" + index));
      const { intent } = store.recordDispatchIntent(spaceId, {
        memberId: spaceId, requestId: randomUUID(), title: "Same title", instruction: "Synthetic only"
      });
      const proof = { intentId: intent.id, bindingGeneration: intent.bindingGeneration, attemptKey: intent.attemptKey, bridgeBinding: randomUUID() };
      assert.equal(store.recordDispatchAcceptance(spaceId, proof), "recorded");
      assert.equal(store.recordDispatchResult(spaceId, proof, { state: "result", taskId: "t1", round: 1, reportId: 1,
        summary: "Same summary", draft: "Synthetic output" }), "recorded");
    }
  } finally { store.close(); }
  // Reconstruct the previous schema without relying on the time of migration.
  usingDatabase(original, {}, db => db.exec(`
    DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups;
    DROP TABLE daily_runs;
    DROP TABLE daily_schedules;
    DROP TABLE dispatch_terminal_observations;
    DROP TABLE conversation_archives;
    ALTER TABLE dispatch_intents DROP COLUMN created_at;
    PRAGMA user_version=13;
  `));
  const before = snapshot(original);
  const sha = fingerprint(original);
  assert.deepEqual(before.integrity, [["ok"]]);
  assert.equal(before.evidence.length, 2);
  assert.deepEqual(before.evidence.map(row => [row.space_id, row.member_id]), [[1, 1], [2, 2]]);

  copyFileSync(original, working);
  openStore(working).close();
  const after = snapshot(working);
  assert.equal(after.version, 24);
  assert.ok(after.tables.includes("conversation_archives"));
  assert.ok(after.tables.includes("dispatch_terminal_observations"));
  assert.ok(after.intentColumns.includes("created_at"));
  assert.deepEqual(after.integrity, [["ok"]]);
  assert.deepEqual(after.foreignKeys, []);
  assert.deepEqual(after.owners, before.owners);
  assert.deepEqual(after.evidence, before.evidence);
  usingDatabase(working, { readOnly: true }, db => {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversation_archives").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM dispatch_intents WHERE created_at IS NOT NULL").get().n, 0);
  });

  copyFileSync(original, future);
  usingDatabase(future, {}, db => db.exec("PRAGMA user_version=999"));
  const futureSha = fingerprint(future);
  assert.throws(() => openStore(future), /版本不兼容/);
  assert.equal(fingerprint(future), futureSha);

  copyFileSync(original, interrupted);
  usingDatabase(interrupted, {}, db => db.exec("CREATE TABLE conversation_archives (fixture INTEGER)"));
  const incompatible = snapshot(interrupted);
  assert.throws(() => openStore(interrupted), /already exists/);
  assert.deepEqual(snapshot(interrupted), incompatible); // The earlier ALTER was also rolled back.

  // Discard the migrated copy. A new working copy of the original matches it byte for byte.
  rmSync(working);
  copyFileSync(original, working);
  assert.equal(fingerprint(working), sha);
  assert.deepEqual(snapshot(working), before);
  assert.equal(fingerprint(original), sha);
});
