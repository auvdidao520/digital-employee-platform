import { once } from "node:events";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { passwordRecord, validCredentials, validUsername } from "./auth.js";
import { readDispatchApprovals } from "./dispatch-approvals.js";
import { createPlatformServer } from "./server.js";
import { openStore, readMemberBinding } from "./store.js";
import { probeVikaBridge } from "./vika-health.js";
import { validBindingKey } from "./vika-identifiers.js";
import { bridgeFromVikaInventory, checkVikaInventory } from "./vika-inventory.js";

const defaultDatabase = fileURLToPath(new URL("../data/platform.sqlite", import.meta.url));
const legacyDatabase = fileURLToPath(new URL("../../data/dep.db", import.meta.url));
const filename = resolve(process.env.DEP_NODE_DB || defaultDatabase);
const [command, ...args] = process.argv.slice(2);

function validDisplayName(value) {
  return Boolean(value?.trim()) && [...value].length <= 60 && !/\p{Cc}/u.test(value);
}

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

function requirePendingBinding(owner, binding) {
  if (!readMemberBinding(filename, owner, binding)) throw new Error("该账号没有登记此实例标识");
}

async function checkMemberBridge(owner, binding, config) {
  const result = await probeVikaBridge({ ...config, token: process.env.DEP_BRIDGE_TOKEN });
  if (result === "bridge-confirmed") requirePendingBinding(owner, binding);
  console.log(result);
  if (result !== "bridge-confirmed") process.exitCode = 1;
}

async function run() {
  process.umask(0o077);
  if (command === "check-vika-inventory") {
    const [inventory, ...extra] = args;
    if (!inventory || extra.length) throw new Error("用法：npm run vika:check-inventory -- <部署清单.json>");
    console.log("inventory-consistent: " + checkVikaInventory(inventory));
    return;
  }
  if (filename === legacyDatabase) throw new Error("Node 平台必须使用独立数据库");
  if (command === "register-member") {
    const [owner, role, name, binding, ...extra] = args;
    if (!owner || !validUsername(owner) || !["leader", "employee"].includes(role) ||
        !validDisplayName(name) || !validBindingKey(binding) || extra.length) {
      throw new Error("用法：npm run member:add -- <账号> <leader|employee> <名称> <实例标识>");
    }
    const store = openStore(filename);
    try {
      if (!store.registerMember(owner, role, name.trim(), binding)) {
        throw new Error("登记失败：账号不存在、实例标识已占用，或空间已有领导");
      }
    } finally {
      store.close();
    }
    console.log("已登记成员，实例待验证");
    return;
  }
  if (command === "check-member-bridge") {
    const [owner, binding, port, expectedBinding, ...extra] = args;
    if (!validUsername(owner) || !validBindingKey(binding) ||
        !/^\d{1,5}$/.test(port ?? "") || !expectedBinding || extra.length) {
      throw new Error("用法：npm run --silent member:check-bridge -- <账号> <实例标识> <本机桥接端口> <预期标记>");
    }
    requirePendingBinding(owner, binding);
    return checkMemberBridge(owner, binding, { port: Number(port), expectedBinding });
  }
  if (command === "check-member-inventory") {
    const [owner, binding, inventory, ...extra] = args;
    if (!validUsername(owner) || !validBindingKey(binding) || !inventory || extra.length) {
      throw new Error("用法：npm run --silent member:check-inventory -- <账号> <实例标识> <部署清单.json>");
    }
    requirePendingBinding(owner, binding);
    return checkMemberBridge(owner, binding, bridgeFromVikaInventory(inventory, binding));
  }
  if (command === "create-account") {
    const [username, displayName, ...extra] = args;
    if (!username || !validDisplayName(displayName) || extra.length) {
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
  const approvals = readDispatchApprovals(process.env.DEP_NODE_DISPATCH_APPROVALS);
  const store = openStore(filename);
  const server = createPlatformServer(store, approvals);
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
