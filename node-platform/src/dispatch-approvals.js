import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { positiveSafeInteger, validBindingKey } from "./vika-identifiers.js";

export function readDispatchApprovals(filename) {
  if (!filename) return [];
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const limit = 64 * 1024;
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > limit) throw Error();
    const data = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < data.length) {
      const count = readSync(fd, data, size, data.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > limit) throw Error();
    const records = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, size)));
    if (!Array.isArray(records)) throw Error();

    const keys = ["spaceId", "memberId", "generation", "bindingKey", "port", "expectedBinding", "token"];
    for (const row of records) {
      if (!row || Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key)) ||
          ![row.spaceId, row.memberId, row.generation].every(positiveSafeInteger) || !validBindingKey(row.bindingKey)) {
        throw Error();
      }
      validateVikaBridgeConfig(row);
    }
    for (const key of [row => row.spaceId + ":" + row.memberId, row => row.bindingKey,
      row => row.port, row => row.expectedBinding.toLowerCase(), row => row.token]) {
      if (new Set(records.map(key)).size !== records.length) throw Error();
    }
    return records;
  } catch {
    throw new Error("文本派工批准配置无效，须为私有文件且目标与桥接身份唯一");
  } finally {
    closeSync(fd);
  }
}
