const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/performance.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const settle = () => new Promise(resolve => setImmediate(resolve));

const ROW = { employeeId: 1, employeeName: "甲", employeeRole: "运营", employeeArchived: 0,
  qualityScore: 90, efficiencyScore: 90, businessScore: 90, complianceScore: 90, costScore: 90, totalScore: 90 };

function page(trend) {
  const charts = [];
  const el = () => ({ hidden: false, textContent: "", className: "", dataset: {},
    replaceChildren() {}, setAttribute() {}, querySelectorAll: () => [] });
  const els = { chartRadar: el(), skelRadar: el(), chartTrend: el(), skelTrend: el() };
  const sandbox = {
    rankBody: { innerHTML: "", querySelectorAll: () => [] },
    rankTitle: { textContent: "" }, updNote: { textContent: "" },
    document: { getElementById: id => els[id] },
    window: {}, esc: v => String(v), reveal() {}, setInterval() {},
    requestAnimationFrame: fn => fn(),
    safeChart: (dom, option) => charts.push(option),
    fetch: async path => ({ ok: true, json: async () => ({ code: 0, data:
      path.endsWith("/api/performance/employee/1")
        ? { employee: { id: 1, name: "甲" },
            latest: { qualityScore: 90, efficiencyScore: 85, businessScore: 80, complianceScore: 95, costScore: 70 },
            trend }
        : path.endsWith("/api/rules")
          ? { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15, weightCost: 10 }
          : [ROW] }) })
  };
  runInNewContext(script, sandbox);
  return { charts };
}

test("绩效趋势纵轴覆盖 0–100，低分不被截掉、缺值不冒充 0（Issue #266）", async () => {
  const p = page([0, 50, 60, 100, null]);
  await settle(); await settle();
  const trend = p.charts.find(c => c.yAxis);
  assert.ok(trend, "趋势图未生成");
  assert.equal(trend.yAxis.min, 0);
  assert.equal(trend.yAxis.max, 100);
  assert.deepEqual(trend.series[0].data, [0, 50, 60, 100, null]);
});
