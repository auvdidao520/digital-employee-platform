const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/task-detail.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("${taskId}", "7").replaceAll("\\${", "${");
const settle = () => new Promise(resolve => setImmediate(resolve));

// 页面脚本只读请求、不触发真实结算：fetch 全部桩掉并记录请求体
function page() {
  const requests = [];
  const inBiz = { value: "85" };
  const sandbox = {
    app: { innerHTML: "" },
    document: { getElementById: id => (id === "inBiz" ? inBiz : null) },
    esc: x => String(x ?? ""),
    icons() {}, toast() {}, alert() {}, animateBars() {},
    fetch: async (path, init = {}) => {
      requests.push({ path, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
      return { json: async () => ({ code: 1, msg: "stub" }) };
    }
  };
  runInNewContext(script, sandbox);
  return { requests, inBiz, sandbox };
}

async function approveBody(value) {
  const p = page();
  await settle();
  p.inBiz.value = value;
  p.sandbox.approveWithBusinessScore();
  await settle();
  const post = p.requests.find(r => r.method === "POST" && r.path.endsWith("/status"));
  assert.ok(post, "应发出审核请求");
  return post.body;
}

test("留空业务结果分时不发送 businessScore，后台按默认值结算（Issue #267）", async () => {
  const body = await approveBody("");
  assert.equal(body.action, "审核通过");
  assert.ok(!("businessScore" in body), "留空不得被转换成 0 分发送");
});

test("显式输入 0 仍按最低分发送（Issue #267）", async () => {
  const body = await approveBody("0");
  assert.equal(body.businessScore, 0);
});

test("正常输入 85 保持不变（Issue #267）", async () => {
  const body = await approveBody("85");
  assert.equal(body.businessScore, 85);
});
