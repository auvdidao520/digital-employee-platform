import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./state.mjs", import.meta.url));
const tables = {
  "java.sqlite": ["sys_user", "leader_chat_turn"],
  "owners.sqlite": ["accounts"],
  "uploads.sqlite": ["original_uploads"],
};
const initial = Buffer.from([0, 1, 254, 255]);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dep-state-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshots = join(root, "source"), volume = join(root, "volume");
  mkdirSync(snapshots);
  mkdirSync(volume);
  for (const [file, names] of Object.entries(tables)) {
    const db = new DatabaseSync(join(snapshots, file));
    try {
      for (const name of names) {
        db.exec("CREATE TABLE " + name + "(id INTEGER PRIMARY KEY, payload BLOB NOT NULL)");
        db.prepare("INSERT INTO " + name + " VALUES (1, ?)").run(initial);
      }
    } finally { db.close(); }
  }
  return { snapshots, volume };
}
function run(...args) {
  const p = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 10000 });
  assert.ifError(p.error);
  return p;
}
function read(path, table, id) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Buffer.from(db.prepare("SELECT payload FROM " + table + " WHERE id=?").get(id).payload); }
  finally { db.close(); }
}

test("restores all three stores and never reseeds writes made after restore", t => {
  const { snapshots, volume } = fixture(t);
  assert.notEqual(run("check", volume).status, 0);
  const restore = run("restore", volume, snapshots);
  assert.equal(restore.status, 0, restore.stderr);
  const paths = JSON.parse(restore.stdout);
  const added = Buffer.from("after-first-start");
  for (const [path, names] of [
    [paths.javaDb, tables["java.sqlite"]], [paths.ownerDb, tables["owners.sqlite"]],
    [paths.uploadDb, tables["uploads.sqlite"]],
  ]) {
    const live = new DatabaseSync(path);
    try {
      for (const table of names) {
        live.prepare("INSERT INTO " + table + " VALUES (2, ?)").run(added);
      }
    } finally { live.close(); }
  }
  const reboot = run("check", volume);
  assert.equal(reboot.status, 0, reboot.stderr);
  assert.deepEqual(JSON.parse(reboot.stdout), paths);
  const overwrite = run("restore", volume, snapshots);
  assert.notEqual(overwrite.status, 0);
  assert.match(overwrite.stderr, /already exists/);
  assert.deepEqual(read(paths.javaDb, "sys_user", 1), initial);
  assert.deepEqual(read(paths.javaDb, "leader_chat_turn", 2), added);
  assert.deepEqual(read(paths.ownerDb, "accounts", 2), added);
  assert.deepEqual(read(paths.uploadDb, "original_uploads", 1), initial);
  assert.deepEqual(read(paths.uploadDb, "original_uploads", 2), added);
  assert.deepEqual(readdirSync(volume), ["sqlite"]);
});

test("partial or malformed snapshots cannot initialize the platform", t => {
  const { snapshots, volume } = fixture(t);
  const attachment = join(snapshots, "uploads.sqlite");
  rmSync(attachment);
  assert.match(run("restore", volume, snapshots).stderr, /Missing or invalid database: uploads.sqlite/);
  writeFileSync(attachment, "not sqlite");
  assert.match(run("restore", volume, snapshots).stderr, /failed validation: uploads.sqlite/);
  assert.equal(existsSync(join(volume, "sqlite")), false);
  assert.deepEqual(readdirSync(volume), []);
});

test("sidecars and an incomplete previously restored store are rejected without overwrites", t => {
  const { snapshots, volume } = fixture(t);
  const wal = join(snapshots, "java.sqlite-wal");
  writeFileSync(wal, "");
  assert.match(run("restore", volume, snapshots).stderr, /includes SQLite sidecars/);
  assert.deepEqual(readdirSync(volume), []);
  rmSync(wal);
  const good = run("restore", volume, snapshots);
  assert.equal(good.status, 0, good.stderr);
  rmSync(JSON.parse(good.stdout).uploadDb);
  assert.match(run("check", volume).stderr, /Missing or invalid database: uploads.sqlite/);
  assert.match(run("restore", volume, snapshots).stderr, /already exists/);
});

test("startup refuses a nonempty wrong-schema or corrupted database in a restored volume", t => {
  const { snapshots, volume } = fixture(t);
  const restored = run("restore", volume, snapshots);
  assert.equal(restored.status, 0, restored.stderr);
  const { ownerDb, uploadDb } = JSON.parse(restored.stdout);
  const owner = new DatabaseSync(ownerDb);
  try {
    owner.exec("ALTER TABLE accounts RENAME TO unrelated");
  } finally {
    owner.close();
  }
  const wrong = run("check", volume);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /Platform database failed validation: owners.sqlite/);
  const ownerAgain = new DatabaseSync(ownerDb);
  try {
    ownerAgain.exec("ALTER TABLE unrelated RENAME TO accounts");
  } finally {
    ownerAgain.close();
  }
  writeFileSync(uploadDb, "not a sqlite database");
  const corrupt = run("check", volume);
  assert.notEqual(corrupt.status, 0);
  assert.match(corrupt.stderr, /Platform database failed validation: uploads.sqlite/);
});

const image = process.env.DEP_STATE_DOCKER_IMAGE;
test("new isolated Docker containers share intact platform state", { skip: !image }, t => {
  const { snapshots } = fixture(t);
  const volume = "dep-state-check-" + randomUUID();
  function docker(...args) {
    const p = spawnSync("docker", args, { encoding: "utf8", timeout: 120000 });
    assert.ifError(p.error);
    assert.equal(p.status, 0, p.stderr);
    return p.stdout;
  }
  docker("volume", "create", volume);
  t.after(() => docker("volume", "rm", volume));
  const base = [
    "run", "--rm", "--network", "none", "--read-only", "--pull", "never",
    "--mount", "type=volume,source=" + volume + ",target=/state,volume-nocopy",
    "--mount", "type=bind,source=" + dirname(cli) + ",target=/tool,readonly",
  ];
  docker(...base, "--mount", "type=bind,source=" + snapshots + ",target=/snapshot,readonly",
    image, "node", "/tool/state.mjs", "restore", "/state", "/snapshot");
  const active = docker(...base, image, "node", "/tool/state.mjs", "check", "/state");
  const paths = JSON.parse(active);
  const targets = JSON.stringify([
    [paths.javaDb, "sys_user"], [paths.javaDb, "leader_chat_turn"],
    [paths.ownerDb, "accounts"], [paths.uploadDb, "original_uploads"],
  ]);
  docker(...base, image, "node", "--input-type=module", "-e", `
    import { DatabaseSync } from "node:sqlite";
    for (const [file, table] of ${targets}) {
      const db = new DatabaseSync(file);
      try { db.prepare("INSERT INTO " + table + " VALUES (2, ?)").run(Buffer.from([0, 24, 255])); }
      finally { db.close(); }
    }
  `);
  const reopened = docker(...base, image, "node", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { DatabaseSync } from "node:sqlite";
    import { checkPlatformState } from "/tool/state.mjs";
    assert.deepEqual(checkPlatformState("/state"), ${JSON.stringify(paths)});
    for (const [file, table] of ${targets}) {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        assert.deepEqual([...db.prepare("SELECT payload FROM " + table + " WHERE id=1").get().payload], [0, 1, 254, 255]);
        assert.deepEqual([...db.prepare("SELECT payload FROM " + table + " WHERE id=2").get().payload], [0, 24, 255]);
      } finally { db.close(); }
    }
    console.log("persisted across container replacement");
  `);
  assert.match(reopened, /persisted across container replacement/);
});
