<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>总览 · 运营控制台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
<script src="${ctx}/assets/vendor/echarts.min.js"></script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>运营控制台</h1></div>
  <nav class="nav">
    <a href="${ctx}/ops" class="active"><i data-lucide="layout-dashboard"></i>总览</a>
    <a href="${ctx}/ops/accounts"><i data-lucide="users"></i>账号管理</a>
    <a href="${ctx}/ops/spaces"><i data-lucide="boxes"></i>空间管理</a>
    <a href="${ctx}/ops/monitor"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>总览</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <section class="cards">
    <div class="card rv"><div class="label">注册用户</div><div class="num" id="cUser"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">个人空间</div><div class="num" id="cSpace"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">今日活跃</div><div class="num" id="cActive"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">任务总量</div><div class="num" id="cTask"><div class="skel skel-num"></div></div></div>
  </section>
  <section class="grid2">
    <div class="panel rv"><h3>近 7 日任务量</h3><div class="skel skel-chart" id="skelTrend"></div><div id="chartTrend" class="chart"></div></div>
    <div class="panel rv"><h3>平台状态</h3>
      <table><tbody>
        <tr><td>服务状态</td><td><span class="tag t-doing" id="svcStatus">—</span></td></tr>
        <tr><td>数字员工</td><td id="svcEmp">—</td></tr>
        <tr><td>运营管理员</td><td>${fn:escapeXml(sessionScope.loginUser.realName)}</td></tr>
      </tbody></table>
    </div>
  </section>
</main>
<script>
const CTX = "${ctx}";
fetch(CTX + "/api/ops/overview").then(r => r.json()).then(res => {
  const s = res.data;
  countUp(cUser, s.userCount); countUp(cSpace, s.spaceCount);
  countUp(cActive, s.dailyActive); countUp(cTask, s.taskCount);
  svcStatus.textContent = s.serverStatus; svcEmp.textContent = s.employeeCount;
  document.getElementById("skelTrend").remove(); reveal(document);
  safeChart(document.getElementById("chartTrend"), {
    animationDuration: 700, tooltip: {}, grid: { left: 36, right: 16, top: 24, bottom: 28 },
    xAxis: { type: "category", data: s.taskTrend.map(d => d.date.slice(5)) },
    yAxis: { type: "value", minInterval: 1 },
    series: [{ type: "line", smooth: true, symbol: "circle", color: "#0071e3",
      areaStyle: { color: "rgba(0,113,227,.08)" }, data: s.taskTrend.map(d => d.count) }]
  });
});
</script>
</body>
</html>
