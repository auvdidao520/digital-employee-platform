const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/agent-console.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("${employeeId}", "7").replaceAll("\\${", "${");
const settle = () => new Promise(r => setImmediate(r));

const detail = { code: 0, data: {
  employee: { name: "甲", roleType: "代码实现", baseModel: "m", agentStatus: "空闲", skills: "",
    activeTaskCount: 0, todayTaskCount: 0, totalTasks: 0, avgScore: 0 },
  config: { systemPrompt: "v1", tools: "", memoryEnabled: false, temperature: 0.7,
    maxTokens: 1024, concurrencyLimit: 2, dailyTaskLimit: 10 },
  performance: {}, tasks: []
} };

// putImpl 决定 PUT /config 的响应；getCalls 计数 load() 的详情请求
function page(putImpl) {
  const alerts = [], toasts = [];
  let getCalls = 0;
  const elements = {
    app: { innerHTML: "" },
    cPrompt: { value: "v1" }, cMemory: { checked: false },
    cTemp: { value: "0.7" }, cTokens: { value: "1024" },
    cConc: { value: "2" }, cDaily: { value: "10" }
  };
  const sandbox = {
    app: elements.app,
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    fetch: (url, opts) => {
      if (opts && opts.method === "PUT") return putImpl(url, opts);
      getCalls++;
      return Promise.resolve({ json: async () => detail });
    },
    alert: msg => alerts.push(msg),
    esc: s => String(s ?? ""),
    icons: () => {}, toast: msg => toasts.push(msg), animateBars: () => {}, reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { alerts, toasts, elements, sandbox, getCalls: () => getCalls };
}

test("保存等待期间的新编辑不被成功回执覆盖（#390）", async () => {
  let release;
  const slow = new Promise(r => { release = () => r({ json: async () => ({ code: 0, msg: "success" }) }); });
  const { toasts, elements, sandbox, getCalls } = page(() => slow);
  await settle();
  assert.equal(getCalls(), 1);
  sandbox.saveConfig();               // 提交 v1，响应未回
  elements.cPrompt.value = "v2 草稿"; // 等待期间继续编辑，未点第二次保存
  release();
  await settle(); await settle();
  assert.equal(toasts.length, 1);                    // 保存成功有提示
  assert.equal(getCalls(), 1);                       // 未 load() 重建表单
  assert.equal(elements.cPrompt.value, "v2 草稿");   // 新草稿保留
});

test("保存期间未再编辑时成功后照常刷新（#390）", async () => {
  const { elements, sandbox, getCalls } = page(() =>
    Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) }));
  await settle();
  sandbox.saveConfig();
  await settle(); await settle();
  assert.equal(getCalls(), 2); // 回执到达且表单未变，load() 刷新
  assert.equal(elements.cPrompt.value, "v1");
});

test("保存网络失败时提示且保留草稿（#390）", async () => {
  const { alerts, elements, sandbox, getCalls } = page(() =>
    Promise.reject(new TypeError("Failed to fetch")));
  await settle();
  elements.cPrompt.value = "v2 草稿";
  sandbox.saveConfig();
  await settle(); await settle();
  assert.deepEqual(alerts, ["保存请求失败，请检查网络后重试"]);
  assert.equal(getCalls(), 1);
  assert.equal(elements.cPrompt.value, "v2 草稿");
});
