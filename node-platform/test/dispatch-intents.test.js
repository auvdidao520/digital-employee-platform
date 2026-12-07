import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../src/store.js";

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

test("v3 database gains only the local intent table and retains the roster", async t => {
  const file = await setup(t);
  const legacy = new DatabaseSync(file);
  try {
    legacy.exec(`
      DROP TABLE dispatch_intents;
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
    assert.equal(migrated.prepare("PRAGMA user_version").get().user_version, 4);
    assert.deepEqual(migrated.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(migrated.prepare("SELECT DISTINCT state FROM vika_bindings").all().map(row => row.state),
      ["pending_verification"]);
  } finally { migrated.close(); }
});
