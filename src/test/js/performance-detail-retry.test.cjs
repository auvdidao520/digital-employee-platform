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
const DETAIL = { employee: { id: 1, name: "甲" },
  latest: { qualityScore: 90, efficiencyScore: 85, businessScore: 80, complianceScore: 95, costScore: 70 },
  trend: [80, 90] };

function page() {
  let detailCalls = 0, detailOk = false;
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
    fetch: async path => {
      if (path.endsWith("/api/performance/employee/1")) {
        detailCalls++;
        if (!detailOk) return { ok: false, json: async () => ({ code: 1 }) };
        return { ok: true, json: async () => ({ code: 0, data: DETAIL }) };
      }
      return { ok: true, json: async () => ({ code: 0, data: path.endsWith("/api/rules")
        ? { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15, weightCost: 10 }
        : [ROW] }) };
    }
  };
  runInNewContext(script, sandbox);
  return { sandbox, charts, calls: () => detailCalls, recover: () => { detailOk = true; } };
}

test("绩效详情失败后重新点击同一员工会重试并恢复图表（Issue #265）", async () => {
  const p = page();
  await settle(); await settle();
  assert.equal(p.calls(), 1);
  assert.equal(p.charts.length, 0); // 首次失败，未出图
  p.recover();
  await p.sandbox.pick(1);
  assert.equal(p.calls(), 2); // 重新点击发起了新请求
  assert.equal(p.charts.length, 2); // 雷达 + 趋势恢复
  await p.sandbox.pick(1);
  assert.equal(p.calls(), 2); // 成功结果仍缓存，不重复请求
});
