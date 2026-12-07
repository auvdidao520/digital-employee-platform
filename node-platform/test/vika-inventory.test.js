import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkVikaInventory } from "../src/vika-inventory.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "dep-inventory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filename = join(root, "inventory.json");
  const instances = ["alpha", "bravo"].map((id, i) => {
    const workspace = join(root, id, "work");
    const dataDir = join(root, id, "data");
    for (const path of [workspace, dataDir]) mkdirSync(path, { recursive: true });
    return { bindingKey: "bind-" + id, runtimeId: id, workspace, dataDir, bridgePort: 40001 + i,
      expectedBinding: "11111111-2222-3333-abcd-00000000000" + i };
  });
  const save = (rows = instances) => writeFileSync(filename, JSON.stringify({ version: 1, instances: rows }));
  return { root, filename, instances, save };
}

test("CLI checks independent deployment records without opening the platform database", t => {
  const { root, filename, save } = fixture(t);
  const db = join(root, "database", "must-not-be-created.sqlite");
  const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));
  const invoke = () => execFileSync(process.execPath, [entry, "check-vika-inventory", filename],
    { env: { ...process.env, DEP_NODE_DB: db }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  save();
  assert.equal(invoke(), "inventory-consistent: 2");
  writeFileSync(filename, "invalid");
  assert.throws(invoke, error => error.status === 1 && error.stderr.includes("部署清单") && !error.stderr.includes(root));
  assert.equal(existsSync(join(root, "database")), false);
});

test("rejects duplicate binding, runtime, bridge port, and case-normalized bridge marker", t => {
  const { filename, instances: [a, b], save } = fixture(t);
  for (const field of ["bindingKey", "runtimeId", "bridgePort", "expectedBinding"]) {
    save([a, { ...b, [field]: field === "expectedBinding" ? a[field].toUpperCase() : a[field] }]);
    assert.throws(() => checkVikaInventory(filename), new RegExp("第 2 条与第 1 条的 " + field + " 重复"));
  }
});

test("rejects overlap within an instance and across real, nested and symlink directories", t => {
  const { root, filename, instances: [a, b], save } = fixture(t);
  const child = join(a.dataDir, "child");
  const alias = join(root, "alias-path");
  mkdirSync(child);
  symlinkSync(a.dataDir, alias, "junction");
  for (const path of [a.dataDir, child, alias]) {
    save([a, { ...b, workspace: path }]);
    assert.throws(() => checkVikaInventory(filename), /第 2 条 workspace 与 第 1 条 dataDir 目录重叠/);
  }
  save([{ ...a, workspace: child }, b]);
  assert.throws(() => checkVikaInventory(filename), /第 1 条 dataDir 与 第 1 条 workspace 目录重叠/);
});

test("rejects missing, relative or unexpected fields and bounds file size", t => {
  const { root, filename, instances: [a], save } = fixture(t);
  const safeError = pattern => e => pattern.test(e.message) && !e.message.includes(root);
  save([{ ...a, workspace: "relative" }]);
  assert.throws(() => checkVikaInventory(filename), safeError(/绝对目录/));
  save([{ ...a, dataDir: join(root, "missing") }]);
  assert.throws(() => checkVikaInventory(filename), safeError(/可访问的目录/));
  save([{ ...a, bridgePort: undefined }]);
  assert.throws(() => checkVikaInventory(filename), safeError(/字段不合法/));
  save([{ ...a, token: "must-not-appear-in-error" }]);
  assert.throws(() => checkVikaInventory(filename), e => e.message.includes("字段不合法") &&
    !e.message.includes("must-not-appear-in-error"));
  writeFileSync(filename, " ".repeat(128 * 1024 + 1));
  assert.throws(() => checkVikaInventory(filename), safeError(/大小限制/));
});
