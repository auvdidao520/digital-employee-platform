const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/rules.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const settle = () => new Promise(resolve => setImmediate(resolve));

const RULE = { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15,
  weightCost: 10, formula: "", updateTime: "2026-12-10T10:00:00" };

function page(fetchImpl) {
  const puts = [];
  const sandbox = {
    sliders: { innerHTML: "" }, rankBody: { innerHTML: "" },
    saveBtn: { disabled: true }, retryBtn: { hidden: true }, saveTip: { textContent: "" },
    esc: v => String(v), reveal() {}, toast() {}, document: {},
    fetch: (path, opts) => {
      if (opts && opts.method === "PUT") {
        puts.push(JSON.parse(opts.body));
        return Promise.resolve({ json: async () => ({ code: 0, data: RULE }) });
      }
      return fetchImpl(path);
    }
  };
  runInNewContext(script, sandbox);
  return { puts, sandbox };
}
const okFetch = async path => ({ json: async () => ({ code: 0,
  data: path.endsWith("/api/rules") ? RULE : [] }) });

test("保存按钮在 HTML 中初始禁用（Issue #313）", () => {
  assert.ok(jsp.includes('id="saveBtn" type="button" disabled'));
});

test("权重未加载完成时点击保存不发出空配置请求（Issue #313）", async () => {
  const p = page(() => new Promise(() => {})); // 初始读取一直不返回
  await settle();
  assert.equal(p.sandbox.saveBtn.disabled, true);
  p.sandbox.saveBtn.onclick();
  await settle();
  assert.equal(p.puts.length, 0);
});

test("加载失败时提示并可重新加载，成功后才能保存实际权重（Issue #313）", async () => {
  let fail = true;
  const p = page(path => fail ? Promise.reject(new Error("down")) : okFetch(path));
  await settle();
  assert.equal(p.sandbox.saveBtn.disabled, true);
  assert.ok(p.sandbox.saveTip.textContent.includes("加载失败"), p.sandbox.saveTip.textContent);
  assert.equal(p.sandbox.retryBtn.hidden, false);
  p.sandbox.saveBtn.onclick();
  assert.equal(p.puts.length, 0);
  fail = false;
  p.sandbox.retryBtn.onclick();
  await settle();
  assert.equal(p.sandbox.saveBtn.disabled, false);
  p.sandbox.saveBtn.onclick();
  await settle();
  assert.equal(p.puts.length, 1);
  assert.equal(p.puts[0].weightQuality, 35);
});
