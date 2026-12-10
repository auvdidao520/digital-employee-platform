const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/performance.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start, jsp.indexOf("</script>", start))
  .replaceAll("${ctx}", "/dep").replaceAll("\\${", "${");
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

const row = (id, name, totalScore) => ({ employeeId: id, employeeName: name, employeeRole: "运营",
  employeeArchived: 0, qualityScore: 90, efficiencyScore: 90, businessScore: 90,
  complianceScore: 90, costScore: 90, totalScore });
const detail = (id, name, trend) => ({ employee: { id, name },
  latest: { qualityScore: 90, efficiencyScore: 85, businessScore: 80, complianceScore: 95, costScore: 70 },
  trend });

function page() {
  const calls = { ranking: 0, detail1: 0, detail2: 0 };
  const charts = [];
  let releaseDetail2;
  const detail2Pending = new Promise(r => { releaseDetail2 = r; });
  let autoRefresh = null;
  const el = () => ({ hidden: false, textContent: "", className: "", dataset: {},
    replaceChildren() {}, setAttribute() {}, querySelectorAll: () => [] });
  const els = { chartRadar: el(), skelRadar: el(), chartTrend: el(), skelTrend: el() };
  const ok = data => ({ ok: true, json: async () => ({ code: 0, data }) });
  const sandbox = {
    rankBody: { innerHTML: "", querySelectorAll: () => [] },
    rankTitle: { textContent: "" }, updNote: { textContent: "" },
    document: { getElementById: id => els[id] },
    window: {}, esc: v => String(v), reveal() {},
    setInterval: fn => { autoRefresh = fn; },
    requestAnimationFrame: fn => fn(),
    safeChart: (dom, option) => charts.push(option),
    fetch: async path => {
      if (path.endsWith("/api/performance/ranking")) {
        calls.ranking++;
        // 每轮综合分不同（90/91/92），便于断言排行确实刷新到了最新一轮
        return ok([row(1, "甲", 89 + calls.ranking), row(2, "乙", 88)]);
      }
      if (path.endsWith("/api/performance/employee/1")) {
        calls.detail1++;
        return ok(detail(1, "甲", [80, 90]));
      }
      if (path.endsWith("/api/performance/employee/2")) {
        calls.detail2++;
        await detail2Pending; // 乙的详情悬挂，直到测试手动放行
        return ok(detail(2, "乙", [85, 88]));
      }
      return ok({ weightQuality: 35, weightEfficiency: 20, weightBusiness: 20,
        weightCompliance: 15, weightCost: 10 }); // /api/rules
    }
  };
  runInNewContext(script, sandbox);
  return { sandbox, charts, calls, autoRefresh: () => autoRefresh(),
    releaseDetail2: () => releaseDetail2() };
}

test("单个未选员工详情悬挂不挡排行榜自动刷新，迟到详情不覆盖新一轮（Issue #369）", async () => {
  const p = page();
  await settle();
  assert.equal(p.calls.ranking, 1);
  assert.equal(p.charts.length, 2); // 选中员工甲的雷达 + 趋势正常出图
  assert.match(p.sandbox.rankBody.innerHTML, /">90<\/b>/);

  // 乙详情仍悬挂时连续触发两次自动刷新：排行必须照常刷新（旧实现此处全被跳过）
  p.autoRefresh();
  await settle();
  p.autoRefresh();
  await settle();
  assert.equal(p.calls.ranking, 3);
  assert.match(p.sandbox.rankBody.innerHTML, /">92<\/b>/); // 已是最新一轮排行
  assert.equal(p.calls.detail1, 3); // 已返回的详情每轮重新请求
  assert.equal(p.calls.detail2, 1); // 悬挂的详情复用在途请求，不随周期叠加
  // 乙走势未确认：名次升降显示 —，不造假数据
  assert.doesNotMatch(p.sandbox.rankBody.innerHTML, /[▲▼]/);

  // 乙详情迟到返回：补齐走势（甲 ▲1、乙 ▼1），且不得把排行覆盖回旧一轮
  p.releaseDetail2();
  await settle();
  assert.match(p.sandbox.rankBody.innerHTML, /▲1/);
  assert.match(p.sandbox.rankBody.innerHTML, /▼1/);
  assert.match(p.sandbox.rankBody.innerHTML, /">92<\/b>/);
  assert.doesNotMatch(p.sandbox.rankBody.innerHTML, /">90<\/b>/);
});
