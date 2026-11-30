<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>规则配置 · 数字员工平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<style>
.rule-row{display:grid;grid-template-columns:110px 1fr 60px;gap:14px;align-items:center;padding:10px 0;border-bottom:1px solid #efe9da;font-size:14.5px}
.rule-row input[type=range]{width:100%;accent-color:var(--teal)}
.rule-row output{font-weight:700;color:var(--ink);text-align:right}
.formula{background:#0e2a23;color:#d9e8dc;border-radius:10px;padding:14px 16px;font-family:ui-monospace,Menlo,monospace;font-size:13.5px;line-height:1.7;overflow-x:auto;width:100%;border:none;resize:vertical;min-height:64px}
</style>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1><p>协作 · 绩效 · 闭环</p></div>
  <nav class="nav">
    <a href="${ctx}/dashboard">总览看板</a><a href="${ctx}/task/list">任务协作</a>
    <a href="${ctx}/employee/list">数字员工</a>
    <a href="${ctx}/performance">绩效看板</a><a href="${ctx}/rules" class="active">规则配置</a><a href="${ctx}/logout">退出登录</a>
  </nav>
  <div class="side-foot">员工原型：OVSA<br>Router 派单 · Worker 执行 · 绩效回流</div>
</aside>
<main class="main">
  <div class="topbar"><div><h2>规则配置</h2><div class="sub">权重与公式保存到 score_rule 表，之后的验收结算立即按新规则计算；历史记录不回改</div></div>
  <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div></div>
  <div class="grid2">
    <div class="panel"><h3>五维权重</h3><div id="sliders"></div>
      <p style="font-size:12.5px;color:var(--muted);margin-top:12px">权重之和不必等于 100，公式中已做归一化。拖动滑杆，下方排行榜按新权重即时预览重算。</p>
      <button class="btn" id="saveBtn" type="button">保存规则</button>
      <p id="saveTip" style="font-size:12.5px;color:var(--teal);margin-top:10px"></p></div>
    <div class="panel"><h3>评分公式（QLExpress 表达式）</h3>
      <textarea class="formula" id="inFormula" spellcheck="false"></textarea>
      <p style="font-size:12.5px;color:var(--muted);margin-top:12px">可用变量：quality / efficiency / business / compliance / cost 为五维原始分，wq / we / wb / wc / wo 为对应权重。维度原始分由任务记录自动生成：质量看打回次数，效率看完成与截止时间，合规看转交次数，成本看执行步骤数，业务结果由主管验收时给出。指标口径借鉴开源评估框架 DeepEval。</p></div>
  </div>
  <div class="panel"><h3>按当前权重重算的排行榜（预览）</h3>
    <table><thead><tr><th>名次</th><th>员工</th><th>岗位</th><th>综合分</th><th>较已保存规则变化</th></tr></thead>
    <tbody id="rankBody"></tbody></table></div>
</main>
<script>
const CTX = "${ctx}";
const NAMES = { quality: "质量", efficiency: "效率", business: "业务结果", compliance: "合规", cost: "成本效益" };
const FIELDS = { quality: "weightQuality", efficiency: "weightEfficiency", business: "weightBusiness", compliance: "weightCompliance", cost: "weightCost" };
const DIMS = { quality: "qualityScore", efficiency: "efficiencyScore", business: "businessScore", compliance: "complianceScore", cost: "costScore" };
let rule = null, ranking = [], w = {}, base = {};
function totalScore(e, weights) {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  return Math.round(Object.keys(weights).reduce((a, k) => a + e[DIMS[k]] * weights[k], 0) / sum * 10) / 10;
}
function renderSliders() {
  sliders.innerHTML = Object.keys(w).map(k =>
    `<div class="rule-row"><span>\${NAMES[k]}</span><input type="range" min="0" max="60" value="\${w[k]}" oninput="w.\${k}=+this.value;this.nextElementSibling.value=this.value;render()"><output>\${w[k]}</output></div>`).join("");
}
function render() {
  const rows = ranking.map(e => ({ ...e, total: totalScore(e, w) })).sort((a, b) => b.total - a.total);
  rankBody.innerHTML = rows.map((e, i) => {
    const d = Math.round((e.total - base[e.employeeId]) * 10) / 10;
    return `<tr><td>\${i + 1}</td><td><b>\${e.employeeName}</b></td><td>\${e.employeeRole}</td><td><b style="color:var(--teal)">\${e.total}</b></td>` +
      `<td style="color:\${d > 0 ? "var(--teal)" : d < 0 ? "var(--red)" : "var(--muted)"}">\${d > 0 ? "+" : ""}\${d}</td></tr>`;
  }).join("");
}
Promise.all([
  fetch(CTX + "/api/rules").then(r => r.json()),
  fetch(CTX + "/api/performance/ranking").then(r => r.json())
]).then(([ruleRes, rankRes]) => {
  rule = ruleRes.data; ranking = rankRes.data;
  Object.keys(FIELDS).forEach(k => w[k] = rule[FIELDS[k]]);
  inFormula.value = rule.formula;
  ranking.forEach(e => base[e.employeeId] = totalScore(e, w));
  renderSliders(); render();
});
saveBtn.onclick = () => {
  const body = { formula: inFormula.value };
  Object.keys(FIELDS).forEach(k => body[FIELDS[k]] = w[k]);
  fetch(CTX + "/api/rules", { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) }).then(r => r.json()).then(res => {
      if (res.code !== 0) { saveTip.textContent = res.msg; return; }
      rule = res.data;
      ranking.forEach(e => base[e.employeeId] = totalScore(e, w));
      render();
      saveTip.textContent = "已保存，之后的验收结算按新规则计算（更新于 " + String(rule.updateTime).replace("T", " ").slice(0, 16) + "）";
    });
};
</script>
</body>
</html>
