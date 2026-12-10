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

// 上期 乙100 甲90 丙80；本期 丙95 甲85 乙70。甲两期都排第二，升降应为 0。
const row = (id, name, total) => ({ employeeId: id, employeeName: name, employeeRole: "运营",
  employeeArchived: 0, qualityScore: total, efficiencyScore: total, businessScore: total,
  complianceScore: total, costScore: total, totalScore: total });
const RANKING = [row(3, "丙", 95), row(1, "甲", 85), row(2, "乙", 70)];
const TRENDS = { 1: [90, 85], 2: [100, 70], 3: [80, 95] };
const detail = id => ({ employee: { id, name: "员工" + id },
  latest: { qualityScore: 90, efficiencyScore: 90, businessScore: 90, complianceScore: 90, costScore: 90 },
  trend: TRENDS[id] });

function page(failId) {
  const el = () => ({ hidden: false, textContent: "", className: "", dataset: {},
    replaceChildren() {}, setAttribute() {}, querySelectorAll: () => [] });
  const els = { chartRadar: el(), skelRadar: el(), chartTrend: el(), skelTrend: el() };
  const sandbox = {
    rankBody: { innerHTML: "", querySelectorAll: () => [] },
    rankTitle: { textContent: "" }, updNote: { textContent: "" },
    document: { getElementById: id => els[id] },
    window: {}, esc: v => String(v), reveal() {}, setInterval() {},
    requestAnimationFrame: fn => fn(),
    safeChart: () => {},
    fetch: async path => {
      const m = path.match(/\/api\/performance\/employee\/(\d+)$/);
      if (m) {
        const id = Number(m[1]);
        if (id === failId) return { ok: false, status: 503, json: async () => ({ code: 1 }) };
        return { ok: true, json: async () => ({ code: 0, data: detail(id) }) };
      }
      return { ok: true, json: async () => ({ code: 0, data: path.endsWith("/api/rules")
        ? { weightQuality: 35, weightEfficiency: 20, weightBusiness: 20, weightCompliance: 15, weightCost: 10 }
        : RANKING }) };
    }
  };
  runInNewContext(script, sandbox);
  return sandbox;
}

test("详情齐全时升降按两期真实名次计算（#392 对照）", async () => {
  const sandbox = page(null);
  await settle(); await settle(); await settle();
  const html = sandbox.rankBody.innerHTML;
  assert.match(html, /▲2/); // 丙 3→1
  assert.match(html, /▼2/); // 乙 1→3
  assert.doesNotMatch(html, /▼1/); // 甲 2→2 无变动
});

test("某员工详情读取失败时升降全部未确认，不按缺人榜单计算（#392）", async () => {
  const sandbox = page(2); // 乙详情 503，排行榜仍完整返回三人
  await settle(); await settle(); await settle();
  const html = sandbox.rankBody.innerHTML;
  assert.match(html, /甲/); // 榜单本身照常显示
  assert.doesNotMatch(html, /[▲▼]/); // 甲不得显示错误的 ▼1，其余也不冒充真实升降
  assert.match(html, /delta flat/);
});
