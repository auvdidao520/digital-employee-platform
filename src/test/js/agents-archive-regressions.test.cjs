const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/agents.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const settle = () => new Promise(r => setImmediate(r));

// deleteImpl 决定 DELETE /api/employees/{id} 的响应；列表请求计数用于断言是否刷新
function page(deleteImpl) {
  const alerts = [], toasts = [];
  let listCalls = 0;
  const elements = {
    agentGrid: { innerHTML: "" }, empForm: {}, formTitle: { textContent: "" },
    fId: { value: "" }, fName: { value: "" }, fRole: { value: "" },
    fSkills: { value: "" }, fModel: { value: "" }, fVika: { value: "" }
  };
  const sandbox = {
    ...elements,
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    window: { scrollTo: () => {} },
    fetch: (url, opts) => {
      if (opts && opts.method === "DELETE") return deleteImpl(url);
      listCalls++;
      return Promise.resolve({ json: async () => ({ code: 0, data: [] }) });
    },
    confirm: () => true,
    alert: msg => alerts.push(msg),
    esc: s => String(s ?? ""),
    icons: () => {}, toast: msg => toasts.push(msg), reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { alerts, toasts, sandbox, listCalls: () => listCalls };
}

test("归档被业务拒绝时显示原因，不报成功也不刷新（#314）", async () => {
  const { alerts, toasts, sandbox, listCalls } = page(() =>
    Promise.resolve({ json: async () => ({ code: 1, msg: "该员工仍有进行中任务，不能归档" }) }));
  await settle();
  sandbox.delEmp(7);
  await settle(); await settle();
  assert.deepEqual(alerts, ["该员工仍有进行中任务，不能归档"]);
  assert.deepEqual(toasts, []);
  assert.equal(listCalls(), 1); // 只有页面初次加载，未因假成功刷新掉员工
});

test("归档请求网络失败时提示重试，不报成功（#314）", async () => {
  const { alerts, toasts, sandbox, listCalls } = page(() =>
    Promise.reject(new TypeError("Failed to fetch")));
  await settle();
  sandbox.delEmp(7);
  await settle(); await settle();
  assert.deepEqual(alerts, ["归档请求失败，请检查网络后重试"]);
  assert.deepEqual(toasts, []);
  assert.equal(listCalls(), 1);
});

test("归档真成功才提示已归档并刷新列表（#314）", async () => {
  const { alerts, toasts, sandbox, listCalls } = page(() =>
    Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) }));
  await settle();
  sandbox.delEmp(7);
  await settle(); await settle();
  assert.deepEqual(alerts, []);
  assert.deepEqual(toasts, ["智能体已归档"]);
  assert.equal(listCalls(), 2);
});
