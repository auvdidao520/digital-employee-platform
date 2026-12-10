const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/employee-board.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start)).replaceAll("${ctx}", "/dep");
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const ok = data => ({ json: async () => ({ code: 0, data }) });
const employee = { id: 3, name: "员工丙", roleType: "代码实现", agentStatus: "空闲",
  activeTaskCount: 1, todayTaskCount: 2, totalTasks: 4, avgScore: 90, skills: "Java" };
const task = { id: 7, title: "当前工单", assigneeId: 3, status: "执行中" };

function page(handlers) {
  const grid = { innerHTML: "" };
  const sandbox = {
    document: { getElementById: () => grid },
    esc: x => String(x ?? ""), icons() {}, animateBars() {}, reveal() {},
    fetch: async path => {
      const url = path.replace(/^\/dep/, "");
      if (handlers[url]) return handlers[url]();
      throw new Error("unexpected " + url);
    }
  };
  runInNewContext(script, sandbox);
  return grid;
}
const healthy = {
  "/api/employees": () => ok([employee]),
  "/api/tasks": () => ok([task])
};

test("config failure keeps employee and task cards, limit shown unavailable", async () => {
  const grid = page({ ...healthy,
    "/api/agents": () => ({ json: async () => ({ code: 503, msg: "配置服务暂不可用", data: null }) }) });
  await settle();
  assert.match(grid.innerHTML, /员工丙/);
  assert.match(grid.innerHTML, /\/task\/detail\/7/);
  assert.match(grid.innerHTML, /当前工单/);
  assert.match(grid.innerHTML, /1 \/ 配置暂不可用/);
  assert.doesNotMatch(grid.innerHTML, /1 \/ 2/);
});

test("config network failure also degrades instead of clearing the board", async () => {
  const grid = page({ ...healthy,
    "/api/agents": () => { throw new Error("offline"); } });
  await settle();
  assert.match(grid.innerHTML, /员工丙/);
  assert.match(grid.innerHTML, /配置暂不可用/);
});

test("healthy config still shows the real concurrency limit", async () => {
  const grid = page({ ...healthy,
    "/api/agents": () => ok([{ employee: { id: 3 }, config: { concurrencyLimit: 5 } }]) });
  await settle();
  assert.match(grid.innerHTML, /1 \/ 5/);
  assert.doesNotMatch(grid.innerHTML, /配置暂不可用/);
});

test("employee data failure still shows an explicit error", async () => {
  const grid = page({
    "/api/employees": () => ({ json: async () => ({ code: 1, msg: "员工列表故障", data: null }) }),
    "/api/tasks": () => ok([task]),
    "/api/agents": () => ok([])
  });
  await settle();
  assert.match(grid.innerHTML, /员工列表故障/);
  assert.doesNotMatch(grid.innerHTML, /员工丙/);
});
