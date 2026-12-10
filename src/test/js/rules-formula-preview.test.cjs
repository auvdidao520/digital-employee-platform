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

const DEFAULT_FORMULA = "(quality*wq + efficiency*we + business*wb + compliance*wc + cost*wo) / (wq + we + wb + wc + wo)";
const ROW = { employeeId: 1, employeeName: "甲", employeeRole: "运营", employeeArchived: 0,
  qualityScore: 100, efficiencyScore: 85, businessScore: 50, complianceScore: 100, costScore: 98, totalScore: 50 };

function page(formula) {
  const rankBody = { innerHTML: "" };
  const sandbox = {
    sliders: { innerHTML: "" }, rankBody,
    saveBtn: {}, retryBtn: {}, saveTip: { textContent: "" },
    esc: v => String(v), reveal() {}, toast() {}, document: {},
    fetch: async path => ({ json: async () => ({ code: 0, data: path.endsWith("/api/rules")
      ? { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15, weightCost: 10,
          formula, updateTime: "2026-12-10T10:00:00" }
      : [ROW] }) })
  };
  runInNewContext(script, sandbox);
  return { rankBody, sandbox };
}

test("已保存自定义公式时排行榜预估按公式求值，不再固定加权平均（Issue #297）", async () => {
  const p = page("business");
  await settle();
  assert.ok(p.rankBody.innerHTML.includes(">50<"), p.rankBody.innerHTML);
  assert.ok(!p.rankBody.innerHTML.includes("86.8"), p.rankBody.innerHTML);
});

test("默认公式下预估与加权平均一致（Issue #297）", async () => {
  const p = page(DEFAULT_FORMULA);
  await settle();
  assert.ok(p.rankBody.innerHTML.includes(">86.8<"), p.rankBody.innerHTML);
});

test("公式非法时退化为加权平均，与服务端降级一致（Issue #297）", async () => {
  const p = page("business + unknownVar");
  await settle();
  assert.ok(p.rankBody.innerHTML.includes(">86.8<"), p.rankBody.innerHTML);
});

test("排行榜综合分标明为预估，与已结算分区分（Issue #297）", () => {
  assert.ok(jsp.includes("<th>预估综合分</th>"));
});
