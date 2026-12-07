import { once } from "node:events";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { passwordRecord, validCredentials } from "./auth.js";
import { createPlatformServer } from "./server.js";
import { openStore } from "./store.js";

const defaultDatabase = fileURLToPath(new URL("../data/platform.sqlite", import.meta.url));
const legacyDatabase = fileURLToPath(new URL("../../data/dep.db", import.meta.url));
const filename = resolve(process.env.DEP_NODE_DB || defaultDatabase);
const [command, username, displayName, ...extra] = process.argv.slice(2);

async function readPassword() {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 130) throw new Error("密码输入超出长度限制");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)).replace(/\r?\n$/, "");
}

async function run() {
  process.umask(0o077);
  if (filename === legacyDatabase) throw new Error("Node 平台必须使用独立数据库");
  if (command === "create-account") {
    if (!username || !displayName?.trim() || [...displayName].length > 60 ||
        /\p{Cc}/u.test(displayName) || extra.length) {
      throw new Error("用法：npm run account:add -- <账号> <姓名>，通过标准输入提供密码");
    }
    if (process.stdin.isTTY) throw new Error("请通过标准输入提供密码，参见 node-platform/README.md");
    const password = await readPassword();
    if (!validCredentials(username, password)) throw new Error("账号或密码格式不正确");
    const record = await passwordRecord(password);
    const store = openStore(filename);
    try {
      if (!store.createAccount(username, displayName.trim(), record)) throw new Error("账号已存在");
    } finally {
      store.close();
    }
    console.log("账号和个人空间已创建");
    return;
  }
  if (command !== undefined) throw new Error("未知命令");

  const configuredPort = process.env.DEP_NODE_PORT ?? "3080";
  const port = Number(configuredPort);
  if (!/^\d{1,5}$/.test(configuredPort) || port > 65535) throw new Error("DEP_NODE_PORT 必须是有效端口");
  const store = openStore(filename);
  const server = createPlatformServer(store);
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
  } catch (error) {
    store.close();
    throw error;
  }

  server.once("close", () => store.close());
  process.once("SIGINT", () => server.close());
  process.once("SIGTERM", () => server.close());
  console.log("数字员工平台 http://127.0.0.1:" + server.address().port);
}

try {
  await run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
