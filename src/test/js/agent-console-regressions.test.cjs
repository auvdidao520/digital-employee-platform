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

function page(fetchImpl) {
  const alerts = [];
  const elements = {
    app: { innerHTML: "" },
    testInput: { value: "你好" },
    testResult: { innerHTML: "" }
  };
  const sandbox = {
    app: elements.app,
    document: { getElementById: id => elements[id], querySelectorAll: () => [] },
    fetch: fetchImpl,
    alert: msg => alerts.push(msg),
    esc: s => String(s ?? ""),
    icons: () => {}, toast: () => {}, animateBars: () => {}, reveal: () => {},
    console
  };
  runInNewContext(script, sandbox);
  return { alerts, elements, sandbox };
}

test("testRun 网络失败时清除加载骨架并提示（#284）", async () => {
  const { alerts, elements, sandbox } = page(url =>
    url.endsWith("/test-run")
      ? Promise.reject(new TypeError("Failed to fetch"))
      : Promise.resolve({ json: async () => ({ code: 1, msg: "x" }) }));
  await settle();
  sandbox.testRun();
  assert.match(elements.testResult.innerHTML, /skel/);
  await settle(); await settle();
  assert.equal(elements.testResult.innerHTML, "");
  assert.deepEqual(alerts, ["测试运行请求失败，请检查网络后重试"]);
});

test("testRun 响应非 JSON 时同样清除骨架（#284）", async () => {
  const { alerts, elements, sandbox } = page(url =>
    url.endsWith("/test-run")
      ? Promise.resolve({ json: async () => { throw new SyntaxError("Unexpected token"); } })
      : Promise.resolve({ json: async () => ({ code: 1, msg: "x" }) }));
  await settle();
  sandbox.testRun();
  await settle(); await settle();
  assert.equal(elements.testResult.innerHTML, "");
  assert.equal(alerts.length, 1);
});
