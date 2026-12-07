import { constants, openSync, closeSync, fstatSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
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
    const resolved = realpathSync(path);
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

export function checkVikaInventory(filename) {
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
      const match = dirs.find(other => (other.dev === dir.dev && other.ino === dir.ino) ||
        inside(other.resolved, dir.resolved) || inside(dir.resolved, other.resolved));
      if (match) throw new Error(dir.label + " 与 " + match.label + " 目录重叠");
      dirs.push(dir);
    }
  }
  return inventory.instances.length;
}
