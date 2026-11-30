<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>绩效看板 · 数字员工平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
<script src="${ctx}/assets/vendor/echarts.min.js"></script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <nav class="nav">
    <a href="${ctx}/chat"><i data-lucide="message-square"></i>会话</a>
    <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>数据总览</a><a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a><a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    <a href="${ctx}/performance" class="active"><i data-lucide="trending-up"></i>绩效看板</a><a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a><a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>绩效看板</h2></div>
  <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div></div>
  <div class="panel rv"><h3 id="rankTitle">员工排行榜</h3>
    <table><thead><tr><th>名次</th><th>员工</th><th>岗位</th><th>质量</th><th>效率</th><th>业务</th><th>合规</th><th>成本</th><th>综合分</th></tr></thead>
    <tbody id="rankBody"><tr><td colspan="9"><div class="skel skel-line"></div></td></tr><tr><td colspan="9"><div class="skel skel-line"></div></td></tr><tr><td colspan="9"><div class="skel skel-line"></div></td></tr></tbody></table></div>
  <section class="grid2">
    <div class="panel rv"><h3>个人五维画像</h3><div class="skel skel-chart" id="skelRadar"></div><div id="chartRadar" class="chart-lg"></div></div>
    <div class="panel rv"><h3>绩效趋势（历次结算综合分）</h3><div class="skel skel-chart" id="skelTrend"></div><div id="chartTrend" class="chart-lg"></div></div>
  </section>
</main>
<script>
const CTX = "${ctx}";
let ranking = [], selId = null;
let radar = null, trend = null;
function ensureCharts() {
  if (!radar) radar = safeChart(document.getElementById("chartRadar"), {});
  if (!trend) trend = safeChart(document.getElementById("chartTrend"), {});
}
function renderRank() {
  rankBody.innerHTML = ranking.map((e, i) =>
    `<tr class="\${e.employeeId === selId ? "sel" : ""}" style="cursor:pointer" onclick="pick(\${e.employeeId})"><td>\${i + 1}</td><td><b>\${e.employeeName}</b></td><td>\${e.employeeRole}</td>` +
    `<td>\${e.qualityScore}</td><td>\${e.efficiencyScore}</td><td>\${e.businessScore}</td><td>\${e.complianceScore}</td><td>\${e.costScore}</td>` +
    `<td><b style="color:var(--accent)">\${e.totalScore}</b></td></tr>`).join("");
}
function pick(id) {
  selId = id; renderRank();
  fetch(CTX + "/api/performance/employee/" + id).then(r => r.json()).then(res => {
    const d = res.data, p = d.latest;
    if (!p) return;
    ["skelRadar", "skelTrend"].forEach(i => { const el = document.getElementById(i); if (el) el.remove(); });
    ensureCharts();
    if (radar) radar.setOption({ animationDuration: 700, tooltip: {}, radar: { indicator: [
      { name: "质量", max: 100 }, { name: "效率", max: 100 }, { name: "业务结果", max: 100 },
      { name: "合规", max: 100 }, { name: "成本", max: 100 }] },
      series: [{ type: "radar", areaStyle: { opacity: .25 }, color: ["#0071e3"],
        data: [{ name: d.employee.name, value: [p.qualityScore, p.efficiencyScore, p.businessScore, p.complianceScore, p.costScore] }] }] });
    if (trend) trend.setOption({ animationDuration: 700, tooltip: {}, xAxis: { type: "category", data: d.trend.map((_, i) => "第" + (i + 1) + "期") },
      yAxis: { type: "value", min: 60, max: 100 },
      series: [{ type: "line", smooth: true, color: "#0071e3", name: d.employee.name, data: d.trend }] });
  });
}
Promise.all([
  fetch(CTX + "/api/performance/ranking").then(r => r.json()),
  fetch(CTX + "/api/rules").then(r => r.json())
]).then(([rankRes, ruleRes]) => {
  ranking = rankRes.data;
  const w = ruleRes.data;
  rankTitle.textContent = "员工排行榜（当前权重：质量 " + w.weightQuality + " · 效率 " + w.weightEfficiency +
    " · 业务 " + w.weightBusiness + " · 合规 " + w.weightCompliance + " · 成本 " + w.weightCost + "）";
  if (ranking.length) pick(ranking[0].employeeId);
  reveal(document);
});
</script>
</body>
</html>
