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

// 按浏览器 Select 语义伪造岗位下拉：赋不存在的 value 后变空（#315 根因）
function roleSelect() {
  const options = ["代码审查", "代码实现", "Bug 修复", "单元测试", "技术文档"]
    .map(v => ({ value: v, textContent: v }));
  let current = options[0].value;
  return {
    options,
    appendChild(opt) { options.push(opt); },
    get value() { return current; },
    set value(v) { current = options.some(o => o.value === v) ? v : ""; }
  };
}

function page(employee) {
  const saves = [];
  const elements = {
    agentGrid: { innerHTML: "" }, formTitle: { textContent: "" },
    empForm: { reset() {} }, empSaveBtn: { disabled: false },
    fId: { value: "" }, fName: { value: "" }, fRole: roleSelect(),
    fSkills: { value: "" }, fModel: { value: "" }, fVika: { value: "" }
  };
  const sandbox = {
    ...elements,
    document: {
      getElementById: id => elements[id], querySelectorAll: () => [],
      createElement: () => ({ value: "", textContent: "" })
    },
    window: { scrollTo: () => {} },
    fetch: (url, opts) => {
      if (opts && (opts.method === "PUT" || opts.method === "POST")) {
        saves.push(JSON.parse(opts.body));
        return Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) });
      }
      return Promise.resolve({ json: async () => ({ code: 0, data: [{ employee, config: {} }] }) });
    },
    confirm: () => true,
    alert: () => {},
    esc: s => String(s ?? ""),
    icons: () => {}, toast: () => {}, reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { elements, sandbox, saves };
}

const legacy = {
  id: 7, name: "小研", roleType: "需求分析", baseModel: "m", agentStatus: "空闲",
  skills: "", activeTaskCount: 0, todayTaskCount: 0, totalTasks: 0, avgScore: 0, vikaInstance: ""
};

test("打开旧岗位员工只改名称保存，岗位不被清空（#315）", async () => {
  const { elements, sandbox, saves } = page(legacy);
  await settle();
  sandbox.editEmp(7);
  assert.equal(elements.fRole.value, "需求分析");
  elements.fName.value = "小研二号";
  elements.empForm.onsubmit({ preventDefault() {} });
  await settle(); await settle();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].name, "小研二号");
  assert.equal(saves[0].roleType, "需求分析");
});

test("显式改选预设岗位仍能保存（#315）", async () => {
  const { elements, sandbox, saves } = page(legacy);
  await settle();
  sandbox.editEmp(7);
  elements.fRole.value = "代码审查";
  elements.empForm.onsubmit({ preventDefault() {} });
  await settle(); await settle();
  assert.equal(saves[0].roleType, "代码审查");
});

test("预设岗位员工编辑不重复补 option（#315）", async () => {
  const { elements, sandbox } = page({ ...legacy, roleType: "单元测试" });
  await settle();
  sandbox.editEmp(7);
  assert.equal(elements.fRole.value, "单元测试");
  assert.equal(elements.fRole.options.length, 5);
});
