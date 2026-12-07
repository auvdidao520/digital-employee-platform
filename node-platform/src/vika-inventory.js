import { constants, openSync, closeSync, fstatSync, readSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { validBindingKey, validBridgeBinding } from "./vika-identifiers.js";

const limit = 128 * 1024;
const maxRecords = 256;
const required = ["bindingKey", "runtimeId", "workspace", "dataDir", "bridgePort", "expectedBinding"];
const distinct = ["bindingKey", "runtimeId", "bridgePort", "expectedBinding"];

function objectWithFields(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function readInventory(filename) {
  let file;
  try {
    file = openSync(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(file).isFile()) throw new Error();
    const bytes = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < bytes.length) {
      const next = readSync(file, bytes, count, bytes.length - count, null);
      if (!next) break;
      count += next;
    }
    if (count > limit) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count)));
  } catch {
    throw new Error("部署清单不可读、超过大小限制或不是有效的 JSON");
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

function location(path, label) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error(label + " 必须是绝对目录");
  try {
    const resolved = realpathSync.native(path);
    const info = statSync(resolved, { bigint: true });
    if (!info.isDirectory()) throw new Error();
    return { label, resolved, dev: info.dev, ino: info.ino };
  } catch {
    throw new Error(label + " 不是可访问的目录");
  }
}

function inside(parent, candidate) {
  const within = relative(parent, candidate);
  return !within || (within !== ".." && !within.startsWith(".." + sep) && !isAbsolute(within));
}

function mountPath(raw) {
  return raw?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

export function inventoryMounts(mountinfo) {
  const mounts = mountinfo.trimEnd().split("\n").map(line => {
    const [id, parentId, device, rawRoot, rawTarget] = line.split(" ", 6);
    const root = mountPath(rawRoot);
    const target = mountPath(rawTarget);
    if (!/^\d+$/.test(id ?? "") || !/^\d+$/.test(parentId ?? "") ||
        !/^\d+:\d+$/.test(device ?? "") || !root || !isAbsolute(root) || !target || !isAbsolute(target)) {
      throw new Error("无法验证 Linux 挂载边界");
    }
    return { id, parentId, device, root, target };
  });
  if (mounts.filter(({ target }) => target === "/").length !== 1) throw new Error("无法验证 Linux 挂载边界");
  return mounts;
}

// Compare kernel filesystem paths for aliases of the same device. A nested
// mount adds a second backing tree, which this single-directory check cannot describe.
export function inventoryBacking(dir, mounts) {
  const fail = () => { throw new Error(dir.label + " 无法确认目录挂载关系"); };
  if (mounts.some(mount => mount.target !== dir.resolved && inside(dir.resolved, mount.target))) fail();
  // Do not choose a longest textual prefix when two enclosing mounts are
  // nested: a later parent mount can hide the apparently more specific child.
  const root = mounts.find(item => item.target === "/");
  const enclosing = mounts.filter(item => item !== root && inside(item.target, dir.resolved));
  const mount = enclosing[0] ?? root;
  if (!mount || enclosing.some(item => item.target !== mount.target ||
      item.device !== mount.device || item.root !== mount.root) ||
      (enclosing.length && !enclosing.some(item => item.parentId === root?.id))) fail();
  return { device: mount.device, path: resolve(mount.root, relative(mount.target, dir.resolved)) };
}

export function overlapsBacking(a, b) {
  return a.device === b.device && (inside(a.path, b.path) || inside(b.path, a.path));
}

function validatedInstances(filename) {
  if (process.platform !== "linux") throw new Error("部署清单预检目前仅支持 Linux 宿主的普通目录");
  let mounts;
  try {
    mounts = inventoryMounts(readFileSync("/proc/self/mountinfo", "utf8"));
  } catch {
    throw new Error("无法验证 Linux 挂载边界");
  }
  const inventory = readInventory(filename);
  if (!objectWithFields(inventory, ["version", "instances"]) || inventory.version !== 1 ||
      !Array.isArray(inventory.instances) || !inventory.instances.length || inventory.instances.length > maxRecords) {
    throw new Error("部署清单需要版本 1 和 1 至 256 条实例记录");
  }
  const keys = new Map(distinct.map(field => [field, new Map()]));
  const dirs = [];
  for (const [index, row] of inventory.instances.entries()) {
    const label = "第 " + (index + 1) + " 条";
    if (!objectWithFields(row, required) || !validBindingKey(row.bindingKey) || !validBindingKey(row.runtimeId) ||
        !Number.isInteger(row.bridgePort) || row.bridgePort < 1 || row.bridgePort > 65535 ||
        !validBridgeBinding(row.expectedBinding)) {
      throw new Error(label + "的实例字段不合法");
    }
    for (const [field, values] of keys) {
      const value = field === "expectedBinding" ? row[field].toLowerCase() : row[field];
      if (values.has(value)) throw new Error(label + "与" + values.get(value) + "的 " + field + " 重复");
      values.set(value, label);
    }
    for (const field of ["workspace", "dataDir"]) {
      const dir = location(row[field], label + " " + field);
      dir.backing = inventoryBacking(dir, mounts);
      const match = dirs.find(other => (other.dev === dir.dev && other.ino === dir.ino) ||
        overlapsBacking(other.backing, dir.backing));
      if (match) throw new Error(dir.label + " 与 " + match.label + " 目录重叠");
      dirs.push(dir);
    }
  }
  return inventory.instances;
}

export function checkVikaInventory(filename) {
  return validatedInstances(filename).length;
}

// Use the same validated snapshot for endpoint selection; do not reread the file.
export function bridgeFromVikaInventory(filename, bindingKey) {
  const instance = validatedInstances(filename).find(row => row.bindingKey === bindingKey);
  if (!instance) throw new Error("部署清单没有登记此实例标识");
  return { port: instance.bridgePort, expectedBinding: instance.expectedBinding };
}
