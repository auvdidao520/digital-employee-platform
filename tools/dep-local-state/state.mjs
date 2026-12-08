// One-time restore of a quiesced, validated platform snapshot into a named volume.
// The private platform launcher runs "check" on every start. Only "restore" writes.
import { chmodSync, copyFileSync, lstatSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const files = Object.freeze(["java.sqlite", "owners.sqlite", "uploads.sqlite"]);
const requiredTables = Object.freeze([["sys_user", "leader_chat_turn"], ["accounts"], ["original_uploads"]]);
const storeName = "sqlite";

function stat(path) {
  try { return lstatSync(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; return undefined; }
}

function directory(path, label) {
  if (!stat(path)?.isDirectory()) throw new Error(label + " must be an existing directory (not a symlink)");
}

function databaseFiles(dir) {
  return files.map(name => {
    const path = join(dir, name);
    const meta = stat(path);
    if (!meta?.isFile() || meta.size === 0) throw new Error("Missing or invalid database: " + name);
    return path;
  });
}

function snapshotFiles(dir) {
  directory(dir, "Snapshot");
  const paths = databaseFiles(dir);
  for (const path of paths) {
    if (["-wal", "-shm", "-journal"].some(suffix => stat(path + suffix))) {
      throw new Error("Snapshot includes SQLite sidecars: " + basename(path));
    }
  }
  return paths;
}

function validateDatabases(paths, { snapshot = false } = {}) {
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      if (snapshot) {
        const result = db.prepare("PRAGMA quick_check").all();
        if (result.length !== 1 || result[0].quick_check !== "ok") throw new Error("invalid SQLite");
      }
      const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
      if (requiredTables[i].some(name => !table.get(name))) throw new Error("wrong database schema");
    } catch {
      const label = snapshot ? "SQLite snapshot" : "Platform database";
      throw new Error(label + " failed validation: " + basename(path));
    } finally {
      db?.close();
    }
  }
}

function statePaths([javaDb, ownerDb, uploadDb]) {
  return { javaDb, ownerDb, uploadDb };
}

export function checkPlatformState(volume) {
  if (typeof volume !== "string" || !volume) throw new Error("Volume path is required");
  const root = resolve(volume);
  directory(root, "Volume");
  const target = join(root, storeName);
  directory(target, "Restored platform state");
  const paths = databaseFiles(target);
  validateDatabases(paths);
  return statePaths(paths);
}

export function restorePlatformState(volume, snapshot) {
  if (![volume, snapshot].every(value => typeof value === "string" && value)) {
    throw new Error("Volume and snapshot paths are required");
  }
  const root = resolve(volume);
  directory(root, "Volume");
  const target = join(root, storeName);
  if (stat(target)) throw new Error("Platform state already exists; restore will not overwrite it");
  const sources = snapshotFiles(resolve(snapshot));

  // Stage the full set on the same volume. A failed copy cannot publish partial state.
  const stage = mkdtempSync(join(root, ".restore-"));
  try {
    for (let i = 0; i < sources.length; i++) {
      const dest = join(stage, files[i]);
      copyFileSync(sources[i], dest);
      chmodSync(dest, 0o600);
    }
    validateDatabases(databaseFiles(stage), { snapshot: true });
    renameSync(stage, target);
  } finally {
    if (stat(stage)) rmSync(stage, { recursive: true });
  }
  return statePaths(files.map(name => join(target, name)));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, volume, snapshot, ...rest] = process.argv.slice(2);
  try {
    if (rest.length || !volume || (action === "restore" ? !snapshot : action !== "check" || snapshot)) {
      throw new Error("Usage: node state.mjs check VOLUME | restore VOLUME SNAPSHOT");
    }
    const paths = action === "restore" ? restorePlatformState(volume, snapshot) : checkPlatformState(volume);
    console.log(JSON.stringify(paths));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
