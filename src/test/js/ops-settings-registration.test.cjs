const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/ops-settings.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start)).replaceAll("${ctx}", "/dep");
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const ok = open => ({ json: async () => ({ code: 0, data: { registrationOpen: open } }) });

// serverOpen 模拟服务端真实状态；postImpl/getImpl 可注入故障
function page({ serverOpen = true, postImpl, getImpl } = {}) {
  const state = { serverOpen, posts: 0, gets: 0, toasts: [] };
  const sandbox = {
    regState: { textContent: "—", className: "" },
    btnReg: { textContent: "切换", disabled: true, onclick: null },
    reveal() {}, document: {}, URLSearchParams, toast: m => state.toasts.push(m),
    fetch: (path, opts) => {
      if (opts && opts.method === "POST") {
        state.posts++;
        const open = opts.body.get("open") === "true";
        return postImpl ? postImpl(state, open)
          : Promise.resolve((state.serverOpen = open, ok(open)));
      }
      state.gets++;
      return getImpl ? getImpl(state) : Promise.resolve(ok(state.serverOpen));
    }
  };
  runInNewContext(script, sandbox);
  return { state, sandbox };
}

test("保存已生效但回执丢失时重读并显示真实状态（Issue #343）", async () => {
  const p = page({ postImpl: (s, open) => { s.serverOpen = open; return Promise.reject(new Error("reset")); } });
  await settle();
  assert.equal(p.sandbox.regState.textContent, "开启");
  p.sandbox.btnReg.onclick(); // 关闭注册，服务端已保存但响应中断
  await settle();
  assert.equal(p.state.posts, 1);
  assert.equal(p.state.gets, 2, "回执不明确后应重读核对");
  assert.equal(p.sandbox.regState.textContent, "关闭");
  assert.equal(p.sandbox.btnReg.textContent, "开启注册");
  assert.equal(p.sandbox.btnReg.disabled, false);
  assert.ok(!p.state.toasts.some(m => m.includes("未改变")), p.state.toasts.join("；"));
});

test("重读也失败时不猜状态，重试只重读不翻转（Issue #343）", async () => {
  let getFails = false;
  const p = page({
    postImpl: (s, open) => { s.serverOpen = open; getFails = true; return Promise.reject(new Error("reset")); },
    getImpl: s => getFails ? Promise.reject(new Error("down")) : Promise.resolve(ok(s.serverOpen))
  });
  await settle();
  p.sandbox.btnReg.onclick();
  await settle();
  assert.equal(p.sandbox.regState.textContent, "读取失败");
  assert.equal(p.sandbox.btnReg.textContent, "重试");
  assert.equal(p.sandbox.btnReg.disabled, false);
  const posts = p.state.posts, gets = p.state.gets;
  p.sandbox.btnReg.onclick(); // 重试：只能重读，不得再次翻转
  await settle();
  assert.equal(p.state.posts, posts, "重试不得再次提交切换");
  assert.equal(p.state.gets, gets + 1);
  getFails = false;
  p.sandbox.btnReg.onclick();
  await settle();
  assert.equal(p.sandbox.regState.textContent, "关闭");
  assert.equal(p.state.posts, posts);
});

test("服务端明确拒绝时保留原状态并提示原因（Issue #343）", async () => {
  const p = page({ postImpl: () => Promise.resolve({ json: async () => ({ code: 1, msg: "无权限", data: null }) }) });
  await settle();
  p.sandbox.btnReg.onclick();
  await settle();
  assert.equal(p.sandbox.regState.textContent, "开启");
  assert.equal(p.state.gets, 1, "明确拒绝不需要重读");
  assert.ok(p.state.toasts.some(m => m.includes("无权限")), p.state.toasts.join("；"));
});

test("初始读取失败时重试只重读（Issue #290 回归）", async () => {
  let fail = true;
  const p = page({ getImpl: s => fail ? Promise.reject(new Error("down")) : Promise.resolve(ok(s.serverOpen)) });
  await settle();
  assert.equal(p.sandbox.regState.textContent, "读取失败");
  assert.equal(p.sandbox.btnReg.textContent, "重试");
  fail = false;
  p.sandbox.btnReg.onclick();
  await settle();
  assert.equal(p.state.posts, 0);
  assert.equal(p.sandbox.regState.textContent, "开启");
});
