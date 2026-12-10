import { conversationDispatch } from "./conversation-dispatch.js";
import { createScheduleRunner } from "./schedule-runner.js";
import { once } from "node:events";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { passwordRecord, validCredentials, validUsername } from "./auth.js";
import { readDispatchApprovals } from "./dispatch-approvals.js";
import { createPlatformServer } from "./server.js";
import { readMemberKnowledgeAccess } from "./member-knowledge.js";
import { readLeaderAccess } from "./leader-readonly.js";
import { readKnowledgeAccess } from "./private-knowledge.js";
import { openStore, readMemberBinding, readTeamAdminAudit } from "./store.js";
import { validEmployeeQuota } from "./team-expansion.js";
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

function requirePendingBinding(owner, binding, marker=null) {
  if (!readMemberBinding(filename, owner, binding, marker)) throw new Error(marker===null?
    "该账号没有登记此实例标识":"该账号没有登记此实例标识，或桥接标记已用于其他绑定");
}

async function checkMemberBridge(owner, binding, config) {
  requirePendingBinding(owner,binding,config.expectedBinding);
  const result = await probeVikaBridge({ ...config, token: process.env.DEP_BRIDGE_TOKEN });
  if (result === "bridge-confirmed") requirePendingBinding(owner, binding,config.expectedBinding);
  console.log(result);
  if (result !== "bridge-confirmed") process.exitCode = 1;
}

const adminNumber = value => /^\d{1,16}$/.test(value ?? "") ? Number(value) : NaN;

async function run() {
  process.umask(0o077);
  if (command === "check-vika-inventory") {
    const [inventory, ...extra] = args;
    if (!inventory || extra.length) throw new Error("用法：npm run vika:check-inventory -- <部署清单.json>");
    console.log("inventory-consistent: " + checkVikaInventory(inventory));
    return;
  }
  if (filename === legacyDatabase) throw new Error("Node 平台必须使用独立数据库");
  if (command === "list-admin-audit") {
    const [owner, cursor, ...extra] = args;
    const before = cursor === undefined ? undefined : adminNumber(cursor);
    if (!validUsername(owner) || extra.length || (cursor !== undefined && (!Number.isSafeInteger(before) || before < 1))) {
      throw new Error("只需指定有效账号和可选分页游标");
    }
    const audit = readTeamAdminAudit(filename, owner, before);
    if (!audit) throw new Error("账号不存在");
    console.log(JSON.stringify(audit));
    return;
  }
  if (command === "register-member") {
    const [owner, role, name, binding, ...extra] = args;
    if (!owner || !validUsername(owner) || !["leader", "employee"].includes(role) ||
        !validDisplayName(name) || !validBindingKey(binding) || extra.length) {
      throw new Error("用法：npm run member:add -- <账号> <leader|employee> <名称> <实例标识>");
    }
    const store = openStore(filename);
    try {
      if (!store.registerMember(owner, role, name.trim(), binding)) {
        throw new Error("登记失败：请检查账号、实例标识、员工额度或现有领导");
      }
    } finally {
      store.close();
    }
    console.log("已登记成员，实例待验证");
    return;
  }
  if (["set-employee-quota", "set-team-role-profile", "list-expansion", "decide-expansion", "bind-approved-employee", "set-expansion-reviewer"].includes(command)) {
    const [owner, value, option, ...extra] = args;
    const integer = adminNumber(value);
    if (!validUsername(owner) || extra.length) throw new Error("请指定有效账号和参数");
    const store = openStore(filename);
    try {
      switch (command) {
        case "set-team-role-profile": {
          const state = option === undefined ? store.setTeamRoleProfile(owner,value) : "invalid-role";
          if (state === "too-many-employees") throw new Error("模板额度低于现有员工数；先显式配置账号额度。");
          if (state !== "saved") throw new Error("请指定已有账号与 product、engineering 或 marketing。");
          console.log("已为该账号设置团队模板，未创建员工或启动实例。");
          break;
        }
        case "set-employee-quota":
          if (option !== undefined || !validEmployeeQuota(integer) || !store.setEmployeeQuota(owner, integer)) {
            throw new Error("额度必须为 0–1000，且不得低于账号现有员工数");
          }
          console.log("已设置员工额度");
          break;
        case "list-expansion": {
          if (value !== undefined) throw new Error("只需指定账号");
          const requests = store.pendingExpansionRequests(owner);
          if (!requests) throw new Error("账号不存在");
          console.log(JSON.stringify(requests));
          break;
        }
        case "decide-expansion": {
          const result = store.decideExpansion(owner, integer, option);
          if (!result) throw new Error("申请不存在、已处理，或审批参数/额度无效");
          console.log(JSON.stringify(result));
          break;
        }
        case "set-expansion-reviewer":
          if (option !== undefined || !["grant", "revoke"].includes(value) ||
              !store.setExpansionReviewer(owner, value === "grant")) throw new Error("请指定存在的账号和 grant 或 revoke");
          console.log(value === "grant" ? "已授权增员审批" : "已撤销增员审批");
          break;
        case "bind-approved-employee":
          if (!Number.isSafeInteger(integer) || integer <= 0 || !validBindingKey(option) ||
              !store.bindApprovedEmployee(owner, integer, option)) throw new Error("员工不是该账号的待绑定员工，或实例已占用");
          console.log("已登记实例，仍需独立验证");
          break;
      }
    } finally {
      store.close();
    }
    return;
  }
  if (command === "rotate-employee-binding") {
    const [owner, member, generation, binding, ...extra]=args;
    if (!validUsername(owner)||extra.length)throw new Error("用法：member:rotate -- <账号> <员工编号> <当前代际> <新实例标识>");
    const store=openStore(filename);
    try {
      const result=store.rotateEmployeeBinding(owner,adminNumber(member),adminNumber(generation),binding);
      if(result.state!=="pending_verification"){
        const errors={"must-pause":"先暂停该员工的新派工。",unresolved:"先核对旧工单与已发追问，仍有未确认结果。",
          "binding-already-used":"实例标识已使用，不能复用。",
          "has-live-attachments":"旧代报告的交付文件仍依赖原实例；暂不能换绑。"};
        throw new Error(errors[result.state]??"员工、绑定代际或参数不匹配。");
      }
      console.log(JSON.stringify(result));
    } finally {store.close();}
    return;
  }
  if (command === "check-member-bridge") {
    const [owner, binding, port, expectedBinding, ...extra] = args;
    if (!validUsername(owner) || !validBindingKey(binding) ||
        !/^\d{1,5}$/.test(port ?? "") || !expectedBinding || extra.length) {
      throw new Error("用法：npm run --silent member:check-bridge -- <账号> <实例标识> <本机桥接端口> <预期标记>");
    }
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
  const knowledge = readKnowledgeAccess(process.env.DEP_NODE_KNOWLEDGE_ACCESS);
  const leaderAccess = readLeaderAccess(process.env.DEP_NODE_LEADER_ACCESS);
  const store = openStore(filename);
  const schedulesEnabled=process.env.DEP_NODE_ENABLE_SCHEDULES==="1";
  const dispatch=conversationDispatch(store,approvals);
  const runner=schedulesEnabled ? createScheduleRunner(store,dispatch) : null;
  const server=createPlatformServer(store,approvals,knowledge,leaderAccess,{dispatch,schedulesEnabled,
    artifactArchiveEnabled:process.env.DEP_NODE_ENABLE_ARTIFACT_ARCHIVE==="1",
    nativeStopEnabled:process.env.DEP_NODE_ENABLE_NATIVE_STOP==="1",
    leaderPlanAccess:readLeaderAccess(process.env.DEP_NODE_LEADER_PLAN_ACCESS),

    memberKnowledgeAccess:readMemberKnowledgeAccess(process.env.DEP_NODE_MEMBER_KNOWLEDGE_ACCESS)});
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
  } catch (error) {
    store.close();
    throw error;
  }

  // Every tick steps the runner, even while earlier dispatches are still in
  // flight: registration of newly due plans must not wait on a slow original
  // instance. The runner bounds outbound concurrency itself. `active` only
  // tracks the latest tick so shutdown can wait for in-flight dispatches
  // (a tick that launched nothing still resolves after them).
  let active;
  function scheduleTick() {
    active=runner.step().catch(error=>console.error("定时派工循环暂时不可用",error));
  }
  const timer=runner ? setInterval(scheduleTick,1000).unref() : null;
  server.once("close", () => {
    if (timer) clearInterval(timer);
    if (active) void active.finally(()=>store.close());
    else store.close();
  });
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
