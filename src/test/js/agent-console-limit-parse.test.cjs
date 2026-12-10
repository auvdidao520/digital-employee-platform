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

// 运行真实 JSP 脚本，捕获 PUT /config 请求体与 alert/toast
function page() {
  const alerts = [], toasts = [], puts = [];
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
      if (opts && opts.method === "PUT") {
        puts.push(JSON.parse(opts.body));
        return Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) });
      }
      return Promise.resolve({ json: async () => detail });
    },
    alert: msg => alerts.push(msg),
    esc: s => String(s ?? ""),
    icons: () => {}, toast: msg => toasts.push(msg), animateBars: () => {}, reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { alerts, toasts, puts, elements, sandbox };
}

test("科学计数法完整解析，不截断成前缀（#431）", async () => {
  const { alerts, toasts, puts, elements, sandbox } = page();
  await settle();
  elements.cDaily.value = "1e2";      // 100，不是 1
  elements.cTokens.value = "1.024e3"; // 1024，不是 1
  elements.cConc.value = "2.0";       // 整数值 2
  sandbox.saveConfig();
  await settle(); await settle();
  assert.deepEqual(alerts, []);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].dailyTaskLimit, 100);
  assert.equal(puts[0].maxTokens, 1024);
  assert.equal(puts[0].concurrencyLimit, 2);
  assert.equal(toasts.length, 1);
});

test("非整数并发上限被拦截提示，不发保存请求（#431）", async () => {
  const { alerts, toasts, puts, elements, sandbox } = page();
  await settle();
  elements.cConc.value = "2.9"; // 不得悄悄变成 2
  sandbox.saveConfig();
  await settle(); await settle();
  assert.equal(puts.length, 0);
  assert.equal(toasts.length, 0);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /并发上限/);
});

test("每日任务上限为空被拦截提示，不发保存请求（#431）", async () => {
  const { alerts, puts, elements, sandbox } = page();
  await settle();
  elements.cDaily.value = "";
  sandbox.saveConfig();
  await settle(); await settle();
  assert.equal(puts.length, 0);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /每日任务上限/);
});

test("max tokens 非整数/带尾巴字符串被拦截提示（#431）", async () => {
  for (const bad of ["1024.5", "1024abc", "0x400"]) {
    const { alerts, puts, elements, sandbox } = page();
    await settle();
    elements.cTokens.value = bad;
    sandbox.saveConfig();
    await settle(); await settle();
    assert.equal(puts.length, 0, bad);
    assert.equal(alerts.length, 1, bad);
    assert.match(alerts[0], /max tokens/);
  }
});

test("普通整数照常保存（#431）", async () => {
  const { alerts, puts, elements, sandbox } = page();
  await settle();
  elements.cDaily.value = "50";
  sandbox.saveConfig();
  await settle(); await settle();
  assert.deepEqual(alerts, []);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].dailyTaskLimit, 50);
  assert.equal(puts[0].concurrencyLimit, 2);
  assert.equal(puts[0].maxTokens, 1024);
});
