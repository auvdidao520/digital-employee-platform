<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>规则配置 · 数字员工平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <nav class="nav">
    <a href="${ctx}/chat"><i data-lucide="message-square"></i>会话</a>
    <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>数据总览</a><div class="nav-group">看板</div>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    <a href="${ctx}/rules" class="active"><i data-lucide="sliders-horizontal"></i>规则配置</a><a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>规则配置</h2></div>
  <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div></div>
  <div class="grid2">
    <div class="panel rv"><h3>五维权重</h3><div id="sliders"></div>
      
      <button class="btn" id="saveBtn" type="button"><i data-lucide="save"></i>保存规则</button>
      <p id="saveTip" style="font-size:12.5px;color:var(--accent);margin-top:10px"></p></div>
    <div class="panel rv"><h3>评分公式（QLExpress 表达式）</h3>
      <textarea class="formula" id="inFormula" spellcheck="false"></textarea>
      </div>
  </div>
  <div class="panel rv"><h3>按当前权重重算的排行榜（预览）</h3>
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
    `<div class="rule-row"><span>\${esc(NAMES[k])}</span><input type="range" min="0" max="60" value="\${esc(w[k])}" oninput="w.\${k}=+this.value;this.nextElementSibling.value=this.value;render()"><output>\${esc(w[k])}</output></div>`).join("");
}
function render() {
  const rows = ranking.map(e => ({ ...e, total: totalScore(e, w) })).sort((a, b) => b.total - a.total);
  rankBody.innerHTML = rows.map((e, i) => {
    const d = Math.round((e.total - base[e.employeeId]) * 10) / 10;
    return `<tr><td>\${esc(i + 1)}</td><td><b>\${esc(e.employeeName)}</b></td><td>\${esc(e.employeeRole)}</td><td><b style="color:var(--accent)">\${esc(e.total)}</b></td>` +
      `<td style="color:\${esc(d > 0 ? "var(--accent)" : d < 0 ? "var(--red)" : "var(--muted)")}">\${esc(d > 0 ? "+" : "")}\${d}</td></tr>`;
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
  renderSliders(); render(); reveal(document);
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
      toast("规则已保存");
    });
};
</script>
</body>
</html>
