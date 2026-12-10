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

// saveImpl 决定 POST/PUT /api/employees 的响应；计数保存请求次数
function page(saveImpl) {
  const alerts = [], toasts = [];
  let saveCalls = 0;
  const elements = {
    agentGrid: { innerHTML: "" },
    empForm: { reset: () => {} },
    empSaveBtn: { disabled: false },
    formTitle: { textContent: "" },
    fId: { value: "" }, fName: { value: "小研" }, fRole: { value: "代码实现" },
    fSkills: { value: "" }, fModel: { value: "doubao-seed-1.6" }, fVika: { value: "" }
  };
  const sandbox = {
    ...elements,
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    window: { scrollTo: () => {} },
    fetch: (url, opts) => {
      if (opts && (opts.method === "POST" || opts.method === "PUT")) { saveCalls++; return saveImpl(url, opts); }
      return Promise.resolve({ json: async () => ({ code: 0, data: [] }) });
    },
    confirm: () => true,
    alert: msg => alerts.push(msg),
    esc: s => String(s ?? ""),
    icons: () => {}, toast: msg => toasts.push(msg), reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  const submit = () => sandbox.empForm.onsubmit({ preventDefault: () => {} });
  return { alerts, toasts, sandbox, elements, submit, saveCalls: () => saveCalls };
}

test("新建保存未返回时连续提交只发一次请求（#383）", async () => {
  let release;
  const slow = new Promise(r => { release = () => r({ json: async () => ({ code: 0, msg: "success" }) }); });
  const { elements, submit, saveCalls } = page(() => slow);
  await settle();
  submit();
  submit(); // 第一份保存还没返回就再点一次
  assert.equal(saveCalls(), 1);
  assert.equal(elements.empSaveBtn.disabled, true);
  release();
  await settle(); await settle();
  assert.equal(elements.empSaveBtn.disabled, false);
});

test("保存完成后再次新建仍可正常提交（#383）", async () => {
  const { submit, saveCalls } = page(() =>
    Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) }));
  await settle();
  submit();
  await settle(); await settle();
  submit(); // 独立的第二次新建，不按名称去重
  await settle(); await settle();
  assert.equal(saveCalls(), 2);
});

test("保存请求网络失败时提示重试且可再次提交（#383）", async () => {
  let fail = true;
  const { alerts, elements, submit, saveCalls } = page(() => fail
    ? Promise.reject(new TypeError("Failed to fetch"))
    : Promise.resolve({ json: async () => ({ code: 0, msg: "success" }) }));
  await settle();
  submit();
  await settle(); await settle();
  assert.deepEqual(alerts, ["保存请求失败，请检查网络后重试"]);
  assert.equal(elements.empSaveBtn.disabled, false);
  fail = false;
  submit();
  await settle(); await settle();
  assert.equal(saveCalls(), 2);
});
