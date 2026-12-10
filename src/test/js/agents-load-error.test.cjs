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
const SKELETON = '<div class="agent-card"><div class="skel skel-line w60"></div></div>';
const AGENT = { employee: { id: 1, name: "小研", roleType: "代码审查", baseModel: "m",
  agentStatus: "空闲", skills: "审查", activeTaskCount: 0, todayTaskCount: 0,
  totalTasks: 0, avgScore: 0, vikaInstance: "" }, config: {} };

// listImpl 决定 GET /api/agents 的响应，可在用例中途切换以模拟恢复
function page(listImpl) {
  const elements = {
    agentGrid: { innerHTML: SKELETON }, empForm: {}, formTitle: { textContent: "" },
    empSaveBtn: { disabled: false },
    fId: { value: "" }, fName: { value: "" }, fRole: { value: "", options: [] },
    fSkills: { value: "" }, fModel: { value: "" }, fVika: { value: "" }
  };
  const sandbox = {
    ...elements,
    document: { getElementById: id => elements[id], querySelectorAll: () => [],
      createElement: () => ({}) },
    window: { scrollTo: () => {} },
    fetch: () => listImpl(),
    confirm: () => true, alert: () => {},
    esc: s => String(s ?? ""),
    icons: () => {}, toast: () => {}, reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { elements, sandbox };
}

test("首次读取返回结构化业务错误时退出骨架，显示错误与重试（#435）", async () => {
  const { elements } = page(() =>
    Promise.resolve({ json: async () => ({ code: 1, data: null, msg: "服务暂不可用" }) }));
  await settle(); await settle();
  assert.ok(!elements.agentGrid.innerHTML.includes("skel"), "骨架应被替换");
  assert.match(elements.agentGrid.innerHTML, /智能体列表暂时不可读/);
  assert.match(elements.agentGrid.innerHTML, /onclick="load\(\)">重试<\/button>/);
  assert.ok(!elements.agentGrid.innerHTML.includes("暂无智能体"), "失败不得冒充空列表");
});

test("首次读取网络失败时同样显示错误与重试（#435）", async () => {
  const { elements } = page(() => Promise.reject(new TypeError("Failed to fetch")));
  await settle(); await settle();
  assert.ok(!elements.agentGrid.innerHTML.includes("skel"));
  assert.match(elements.agentGrid.innerHTML, /暂时不可读/);
  assert.match(elements.agentGrid.innerHTML, /重试/);
});

test("确认返回空列表时才显示暂无智能体（#435）", async () => {
  const { elements } = page(() =>
    Promise.resolve({ json: async () => ({ code: 0, data: [] }) }));
  await settle(); await settle();
  assert.match(elements.agentGrid.innerHTML, /暂无智能体/);
  assert.ok(!elements.agentGrid.innerHTML.includes("暂时不可读"));
});

test("失败后点重试、服务恢复时正常渲染员工卡（#435）", async () => {
  let ok = false;
  const { elements, sandbox } = page(() => ok
    ? Promise.resolve({ json: async () => ({ code: 0, data: [AGENT] }) })
    : Promise.resolve({ json: async () => ({ code: 1, data: null }) }));
  await settle(); await settle();
  assert.match(elements.agentGrid.innerHTML, /暂时不可读/);
  ok = true;
  sandbox.load(); // 等同点击错误态的重试按钮
  await settle(); await settle();
  assert.match(elements.agentGrid.innerHTML, /小研/);
  assert.ok(!elements.agentGrid.innerHTML.includes("暂时不可读"));
});
