import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openStore, readMemberBinding } from "../src/store.js";

async function legacyDatabase(t) {
  const directory = await mkdtemp(join(tmpdir(), "dep-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "platform.sqlite");
  const v2 = new DatabaseSync(filename);
  try {
    v2.exec(`
      PRAGMA application_id = 0x4445504e;
      PRAGMA user_version = 2;
      CREATE TABLE accounts (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL, salt BLOB NOT NULL, hash BLOB NOT NULL) STRICT;
      CREATE TABLE spaces (id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id)) STRICT;
      CREATE TABLE sessions (digest TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
        expires_at INTEGER NOT NULL) STRICT;
      CREATE TABLE team_members (id INTEGER PRIMARY KEY, space_id INTEGER NOT NULL REFERENCES spaces(id),
        role TEXT NOT NULL CHECK (role IN ('leader','employee')), name TEXT NOT NULL,
        binding_key TEXT NOT NULL UNIQUE) STRICT;
      CREATE UNIQUE INDEX one_leader_per_space ON team_members (space_id) WHERE role = 'leader';
      CREATE INDEX team_members_space ON team_members (space_id, id);
      INSERT INTO accounts VALUES (1, 'owner.a', 'A', X'00', X'00'), (2, 'owner.b', 'B', X'00', X'00');
      INSERT INTO spaces VALUES (11, 1), (22, 2);
      INSERT INTO team_members VALUES (101, 11, 'leader', 'A lead', 'alpha'),
        (102, 11, 'employee', 'A employee', 'bravo'), (201, 22, 'employee', 'B employee', 'charlie');
    `);
  } finally { v2.close(); }
  return filename;
}

test("v2 roster migrates to pending bindings, retaining ownership and member IDs", async t => {
  const filename = await legacyDatabase(t);
  assert.throws(() => readMemberBinding(filename, "owner.a", "alpha"), /版本不兼容/);
  const store = openStore(filename);
  try {
    assert.deepEqual(store.membersForSpace(11).map(x => x.name), ["A lead", "A employee"]);
    assert.deepEqual(store.membersForSpace(22).map(x => x.name), ["B employee"]);
    assert.equal(store.registerMember("owner.b", "employee", "duplicate", "alpha"), false);
    assert.equal(store.registerMember("owner.a", "leader", "duplicate leader", "another"), false);
    assert.equal(store.registerMember("owner.b", "employee", "new", "delta"), true);
    assert.equal(store.registerMember("owner.missing", "employee", "missing", "echo"), false);
    assert.deepEqual(store.membersForSpace(22).map(x => x.name), ["B employee", "new"]);
  } finally { store.close(); }

  const reopened = openStore(filename);
  reopened.close();
  assert.equal(readMemberBinding(filename, "owner.a", "alpha"), true);
  assert.equal(readMemberBinding(filename, "owner.b", "alpha"), false);
  assert.equal(readMemberBinding(filename, "owner.b", "delta"), true);
  const db = new DatabaseSync(filename);
  try {
    assert.deepEqual(db.prepare("SELECT member_id, generation, state FROM vika_bindings ORDER BY member_id")
      .all().map(Object.values), [101, 102, 201, 202].map(id => [id, 1, "pending_verification"]));
    assert.throws(() => db.exec("INSERT INTO vika_bindings VALUES (101, 2, 'second-alpha', 'pending_verification')"),
      /UNIQUE constraint failed/);
    assert.throws(() => db.exec("UPDATE vika_bindings SET state = 'active' WHERE member_id = 101"), /CHECK constraint failed/);
    db.exec("UPDATE vika_bindings SET state = 'archived' WHERE member_id = 101");
    assert.equal(readMemberBinding(filename, "owner.a", "alpha"), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM vika_bindings WHERE member_id = 101").get().n, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { db.close(); }
});

test("a failed v2 migration rolls back the table rename, roster and version", async t => {
  const filename = await legacyDatabase(t);
  const db = new DatabaseSync(filename);
  try {
    // Force the migration to fail after renaming and copying the roster.
    db.exec("CREATE TABLE vika_bindings (reserved TEXT)");
    assert.throws(() => openStore(filename), /table vika_bindings already exists/);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 2);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'legacy_team_members'").get(), undefined);
    assert.deepEqual(db.prepare("SELECT id, binding_key FROM team_members ORDER BY id").all().map(Object.values),
      [[101, "alpha"], [102, "bravo"], [201, "charlie"]]);
    db.exec("DROP TABLE vika_bindings");
  } finally { db.close(); }
  const retry = openStore(filename);
  retry.close();
  assert.equal(readMemberBinding(filename, "owner.a", "alpha"), true);
});

test("concurrent CLI registrations from two owners leave exactly one member and binding", async t => {
  const filename = await legacyDatabase(t);
  openStore(filename).close();
  const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));
  const run = promisify(execFile);
  const owners = ["owner.a", "owner.b"];
  const results = await Promise.allSettled(owners.map(owner => run(process.execPath,
    [entry, "register-member", owner, "employee", "Race entrant", "contested"],
    { env: { ...process.env, DEP_NODE_DB: filename }, timeout: 7000 })));
  assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
  const winner = results.findIndex(x => x.status === "fulfilled");
  const loser = 1 - winner;
  assert.equal(results[loser].reason.code, 1);
  assert.match(results[loser].reason.stderr, /登记失败/);
  assert.equal(readMemberBinding(filename, owners[winner], "contested"), true);
  assert.equal(readMemberBinding(filename, owners[loser], "contested"), false);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM team_members WHERE name = 'Race entrant'").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM vika_bindings WHERE binding_key = 'contested'").get().n, 1);
  } finally { db.close(); }
});
