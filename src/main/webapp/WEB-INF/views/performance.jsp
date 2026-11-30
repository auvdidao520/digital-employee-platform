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
<script src="https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js"></script>
<style>#chartRadar{height:300px}#chartTrend{height:300px}tr.sel td{background:#f1e8d2}</style>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1><p>协作 · 绩效 · 闭环</p></div>
  <nav class="nav">
    <a href="${ctx}/dashboard">总览看板</a><a href="${ctx}/task/list">任务协作</a>
    <a href="${ctx}/employee/list">数字员工</a>
    <a href="${ctx}/performance" class="active">绩效看板</a><a href="${ctx}/rules">规则配置</a><a href="${ctx}/logout">退出登录</a>
  </nav>
  <div class="side-foot">员工原型：OVSA<br>Router 派单 · Worker 执行 · 绩效回流</div>
</aside>
<main class="main">
  <div class="topbar"><div><h2>绩效看板</h2><div class="sub">每位员工取最新一次结算记录，点员工行看个人画像与趋势</div></div>
  <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div></div>
  <div class="panel"><h3 id="rankTitle">员工排行榜</h3>
    <table><thead><tr><th>名次</th><th>员工</th><th>岗位</th><th>质量</th><th>效率</th><th>业务</th><th>合规</th><th>成本</th><th>综合分</th></tr></thead>
    <tbody id="rankBody"></tbody></table></div>
  <section class="grid2">
    <div class="panel"><h3>个人五维画像</h3><div id="chartRadar"></div></div>
    <div class="panel"><h3>绩效趋势（历次结算综合分）</h3><div id="chartTrend"></div></div>
  </section>
</main>
<script>
const CTX = "${ctx}";
let ranking = [], selId = null;
const radar = echarts.init(document.getElementById("chartRadar"));
const trend = echarts.init(document.getElementById("chartTrend"));
function renderRank() {
  rankBody.innerHTML = ranking.map((e, i) =>
    `<tr class="\${e.employeeId === selId ? "sel" : ""}" style="cursor:pointer" onclick="pick(\${e.employeeId})"><td>\${i + 1}</td><td><b>\${e.employeeName}</b></td><td>\${e.employeeRole}</td>` +
    `<td>\${e.qualityScore}</td><td>\${e.efficiencyScore}</td><td>\${e.businessScore}</td><td>\${e.complianceScore}</td><td>\${e.costScore}</td>` +
    `<td><b style="color:var(--teal)">\${e.totalScore}</b></td></tr>`).join("");
}
function pick(id) {
  selId = id; renderRank();
  fetch(CTX + "/api/performance/employee/" + id).then(r => r.json()).then(res => {
    const d = res.data, p = d.latest;
    if (!p) return;
    radar.setOption({ tooltip: {}, radar: { indicator: [
      { name: "质量", max: 100 }, { name: "效率", max: 100 }, { name: "业务结果", max: 100 },
      { name: "合规", max: 100 }, { name: "成本", max: 100 }] },
      series: [{ type: "radar", areaStyle: { opacity: .25 }, color: ["#1d6f5c"],
        data: [{ name: d.employee.name, value: [p.qualityScore, p.efficiencyScore, p.businessScore, p.complianceScore, p.costScore] }] }] });
    trend.setOption({ tooltip: {}, xAxis: { type: "category", data: d.trend.map((_, i) => "第" + (i + 1) + "期") },
      yAxis: { type: "value", min: 60, max: 100 },
      series: [{ type: "line", smooth: true, color: "#1d6f5c", name: d.employee.name, data: d.trend }] });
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
});
</script>
</body>
</html>
