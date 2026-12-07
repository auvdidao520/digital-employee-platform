import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export function readPrivateJsonFile(filename, limit = 64 * 1024) {
  if (!filename) return null;
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > limit) throw Error();
    const data = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < data.length) {
      const count = readSync(fd, data, size, data.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > limit) throw Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, size)));
  } finally { closeSync(fd); }
}
