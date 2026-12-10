import { readPrivateJsonFile } from "./private-json.js";
import { validateVikaBridgeConfig } from "./vika-bridge-http.js";
import { positiveSafeInteger, validBindingKey } from "./vika-identifiers.js";

export function readDispatchApprovals(filename) {
  if (!filename) return [];
  try {
    const records = readPrivateJsonFile(filename);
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
  }
}
