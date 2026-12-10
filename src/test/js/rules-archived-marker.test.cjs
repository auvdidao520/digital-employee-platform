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

const row = (id, name, archived, score) => ({ employeeId: id, employeeName: name, employeeRole: "运营",
  employeeArchived: archived, qualityScore: score, efficiencyScore: score, businessScore: score,
  complianceScore: score, costScore: score, totalScore: score });

function page(ranking) {
  const rankBody = { innerHTML: "" };
  const sandbox = {
    sliders: { innerHTML: "" }, rankBody,
    saveBtn: {}, retryBtn: {}, saveTip: { textContent: "" },
    esc: v => String(v), reveal() {}, toast() {}, document: {},
    fetch: async path => ({ json: async () => ({ code: 0, data: path.endsWith("/api/rules")
      ? { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15,
          weightCost: 10, formula: "", updateTime: "2026-12-10T10:00:00" }
      : ranking }) })
  };
  runInNewContext(script, sandbox);
  return { rankBody };
}

test("规则页排行榜保留归档员工历史行并标明已归档（Issue #301）", async () => {
  const p = page([row(1, "甲", 1, 90), row(2, "乙", 0, 80)]);
  await settle();
  assert.ok(p.rankBody.innerHTML.includes("<b>甲</b>（已归档）"), p.rankBody.innerHTML);
  assert.ok(p.rankBody.innerHTML.includes("<b>乙</b></td>"), p.rankBody.innerHTML);
  assert.equal((p.rankBody.innerHTML.match(/已归档/g) || []).length, 1);
});
