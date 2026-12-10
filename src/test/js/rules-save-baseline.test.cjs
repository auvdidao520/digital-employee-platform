const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/rules.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${")
  .replace("let rule = null", "var rule = null"); // 让测试能读写草稿 w
const settle = () => new Promise(resolve => setImmediate(resolve));

const ROW = { employeeId: 1, employeeName: "甲", employeeRole: "运营", employeeArchived: 0,
  qualityScore: 100, efficiencyScore: 0, businessScore: 0, complianceScore: 0, costScore: 0, totalScore: 35 };
const ruleData = wq => ({ weightQuality: wq, weightEfficiency: 20, weightBusiness: 20,
  weightCompliance: 15, weightCost: 10, formula: "", updateTime: "2026-12-10T10:00:00" });

function page() {
  const rankBody = { innerHTML: "" };
  const puts = [];
  const sandbox = {
    sliders: { innerHTML: "" }, rankBody,
    saveBtn: {}, retryBtn: {}, saveTip: { textContent: "" },
    esc: v => String(v), reveal() {}, toast() {}, document: {},
    fetch: (path, opts) => {
      if (opts && opts.method === "PUT") {
        return new Promise(res => puts.push({ body: JSON.parse(opts.body),
          reply: data => res({ json: async () => ({ code: 0, data }) }) }));
      }
      return Promise.resolve({ json: async () => ({ code: 0,
        data: path.endsWith("/api/rules") ? ruleData(35) : [ROW] }) });
    }
  };
  runInNewContext(script, sandbox);
  return { rankBody, puts, sandbox };
}

test("保存等待中继续调整，未保存的值不被标为已保存基线（Issue #298）", async () => {
  const p = page();
  await settle();
  p.sandbox.w.quality = 20;
  p.sandbox.saveBtn.onclick();
  assert.equal(p.puts[0].body.weightQuality, 20);
  p.sandbox.w.quality = 60; // 等待回执期间继续调整，未提交
  p.puts[0].reply(ruleData(20));
  await settle();
  // 预估 60/125=48.0，已保存基线 20/85≈23.5，变化应为 +24.5 而非 0
  assert.ok(p.rankBody.innerHTML.includes("+24.5"), p.rankBody.innerHTML);
});

test("连续保存时旧回执不覆盖较新的确认状态（Issue #298）", async () => {
  const p = page();
  await settle();
  p.sandbox.w.quality = 20;
  p.sandbox.saveBtn.onclick();
  p.sandbox.w.quality = 50;
  p.sandbox.saveBtn.onclick();
  p.puts[1].reply(ruleData(50)); // 较新的先确认
  await settle();
  p.puts[0].reply(ruleData(20)); // 旧回执后到，必须被忽略
  await settle();
  // 基线仍为 50/115≈43.5，与当前草稿一致，变化为 0
  assert.ok(!p.rankBody.innerHTML.includes("+20"), p.rankBody.innerHTML);
  assert.ok(p.rankBody.innerHTML.includes(">0</td>"), p.rankBody.innerHTML);
});
