<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>数据总览 · 数字员工协作与绩效平台</title>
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
    <a href="${ctx}/dashboard" class="active"><i data-lucide="layout-dashboard"></i>数据总览</a>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效看板</a>
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>数据总览</h2></div>
    <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div>
  </div>
  <section class="cards">
    <div class="card rv"><div class="label">数字员工</div><div class="num" id="cEmp"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">任务总量</div><div class="num" id="cTask"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">任务完成率</div><div class="num" id="cRate"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">平均绩效分</div><div class="num" id="cScore"><div class="skel skel-num"></div></div></div>
  </section>
  <section class="grid2">
    <div class="panel rv"><h3>任务状态分布</h3><div class="skel skel-chart" id="skelStatus"></div><div id="chartStatus" class="chart"></div></div>
    <div class="panel rv"><h3>近期任务</h3>
      <table><thead><tr><th>任务</th><th>负责员工</th><th>状态</th><th>得分</th></tr></thead>
      <tbody id="recentBody"><tr><td colspan="4"><div class="skel skel-line"></div><div class="skel skel-line w80"></div><div class="skel skel-line w60"></div></td></tr></tbody></table>
    </div>
  </section>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
fetch(CTX + "/api/dashboard/summary").then(r => r.json()).then(res => {
  const s = res.data;
  countUp(cEmp, s.employeeCount); countUp(cTask, s.taskCount);
  countUp(cRate, s.finishRate, "%"); countUp(cScore, s.avgScore);
  recentBody.innerHTML = s.recentTasks.map(t =>
    `<tr><td><a class="link" href="${ctx}/task/detail/\${t.id}">\${t.title}</a></td><td>\${t.employeeName ?? "—"}</td>` +
    `<td><span class="tag \${STATUS_CLASS[t.status]}">\${t.status}</span></td><td>\${t.score ?? "—"}</td></tr>`).join("");
  document.getElementById("skelStatus").remove(); reveal(document);
  safeChart(document.getElementById("chartStatus"), {
    animationDuration: 700, tooltip: {}, color: ["#8e8e93", "#ff9f0a", "#409cff", "#bf5af2", "#0071e3"],
    series: [{ type: "pie", radius: ["46%", "70%"],
      label: { formatter: "{b} {c}" },
      data: s.statusDist.map(d => ({ name: d.status, value: d.count })) }]
  });
});
</script>
</body>
</html>
