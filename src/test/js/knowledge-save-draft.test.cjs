const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { createContext, runInContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/knowledge.jsp"), "utf8");
const first = jsp.indexOf("const CTX");
const script = jsp.slice(first, jsp.indexOf("</script>", first)).replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const ok = data => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) });
const idle = () => new Promise(r => setImmediate(r));
const pending = () => { let send; return { promise: new Promise(r => { send = r; }), send }; };

function page() {
  const dom = new Map(), messages = [], posts = [];
  const get = id => {
    if (!dom.has(id)) dom.set(id, { value: "", style: {}, hidden: true, innerHTML: "",
      textContent: "", querySelectorAll: () => [], scrollIntoView() {} });
    return dom.get(id);
  };
  // 真实表单 reset 会把字段恢复为初始值（空），测试里如实模拟，才能观察草稿是否被清。
  get("kbForm").reset = () => { get("kTitle").value = ""; get("kCategory").value = ""; get("kContent").value = ""; };
  const context = createContext({
    ...Object.fromEntries("kbToolbar kbChips kbGrid kbDetail kbKeyword kbForm kTitle kCategory kContent"
      .split(" ").map(id => [id, get(id)])),
    document: { getElementById: get }, URLSearchParams,
    fetch: async (url, opts = {}) => {
      const key = (opts.method || "GET") + " " + url.replace(/^\/dep/, "");
      if (key === "POST /api/knowledge") { const p = pending(); posts.push(p); return p.promise; }
      if (key === "GET /api/knowledge/categories") return ok(["编码规范"]);
      if (key.startsWith("GET /api/knowledge?")) return ok([]);
      throw Error("unexpected " + key);
    },
    toast: m => messages.push(m), alert: m => messages.push(m), icons() {}, reveal() {},
    setTimeout: () => 0, clearTimeout() {}
  });
  runInContext(script, context);
  return { get, posts, messages };
}

test("保存回执不清空等待期间新写的草稿（Issue #397）", async () => {
  const p = page();
  await idle();
  p.get("kTitle").value = "第一条标题";
  p.get("kCategory").value = "编码规范";
  p.get("kContent").value = "第一条正文";
  p.get("kbForm").onsubmit({ preventDefault() {} });
  assert.equal(p.posts.length, 1);
  // 回执未到期间改填下一条草稿，不点第二次保存
  p.get("kTitle").value = "下一条草稿标题";
  p.get("kContent").value = "下一条草稿正文";
  p.posts[0].send(ok({ id: 9, title: "第一条标题", category: "编码规范", content: "第一条正文" }));
  await idle();
  assert.ok(p.messages.some(m => m.includes("知识条目已新增")));
  assert.equal(p.get("kTitle").value, "下一条草稿标题");
  assert.equal(p.get("kContent").value, "下一条草稿正文");
  assert.equal(p.get("saveKnowledge").disabled, false);
});

test("保存期间未改动时成功后照常清空表单（Issue #397）", async () => {
  const p = page();
  await idle();
  p.get("kTitle").value = "标题";
  p.get("kCategory").value = "编码规范";
  p.get("kContent").value = "正文";
  p.get("kbForm").onsubmit({ preventDefault() {} });
  p.posts[0].send(ok({ id: 9, title: "标题", category: "编码规范", content: "正文" }));
  await idle();
  assert.ok(p.messages.some(m => m.includes("知识条目已新增")));
  assert.equal(p.get("kTitle").value, "");
  assert.equal(p.get("kContent").value, "");
});
