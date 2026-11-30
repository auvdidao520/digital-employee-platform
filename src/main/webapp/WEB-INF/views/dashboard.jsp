<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>总览看板 · 数字员工协作与绩效平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="https://cdn.jsdelivr.net/npm/echarts@5/dist/echarts.min.js"></script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1><p>协作 · 绩效 · 闭环</p></div>
  <nav class="nav">
    <a href="${ctx}/dashboard" class="active">总览看板</a>
    <a href="${ctx}/task/list">任务协作</a>
    <a href="${ctx}/employee/list">数字员工</a>
    <a href="${ctx}/performance">绩效看板</a>
    <a href="${ctx}/rules">规则配置</a>
    <a href="${ctx}/logout">退出登录</a>
  </nav>
  <div class="side-foot">员工原型：OVSA<br>Router 派单 · Worker 执行 · 绩效回流</div>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>总览看板</h2><div class="sub">数据来自任务协作全流程留痕，验收后自动结算绩效</div></div>
    <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div>
  </div>
  <section class="cards">
    <div class="card"><div class="label">数字员工</div><div class="num" id="cEmp">–</div><div class="hint">在岗运行中</div></div>
    <div class="card"><div class="label">任务总量</div><div class="num" id="cTask">–</div><div class="hint">本期累计</div></div>
    <div class="card"><div class="label">任务完成率</div><div class="num" id="cRate">–</div><div class="hint">按期验收口径</div></div>
    <div class="card"><div class="label">平均绩效分</div><div class="num" id="cScore">–</div><div class="hint">五维加权综合分</div></div>
  </section>
  <section class="grid2">
    <div class="panel"><h3>任务状态分布</h3><div id="chartStatus"></div></div>
    <div class="panel"><h3>近期任务</h3>
      <table><thead><tr><th>任务</th><th>负责员工</th><th>状态</th><th>得分</th></tr></thead>
      <tbody id="recentBody"></tbody></table>
    </div>
  </section>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
fetch(CTX + "/api/dashboard/summary").then(r => r.json()).then(res => {
  const s = res.data;
  cEmp.textContent = s.employeeCount; cTask.textContent = s.taskCount;
  cRate.textContent = s.finishRate + "%"; cScore.textContent = s.avgScore;
  recentBody.innerHTML = s.recentTasks.map(t =>
    `<tr><td><a class="link" href="${ctx}/task/detail/\${t.id}">\${t.title}</a></td><td>\${t.employeeName ?? "—"}</td>` +
    `<td><span class="tag \${STATUS_CLASS[t.status]}">\${t.status}</span></td><td>\${t.score ?? "—"}</td></tr>`).join("");
  echarts.init(document.getElementById("chartStatus")).setOption({
    tooltip: {}, color: ["#8a9a90", "#c07f2a", "#33608c", "#6d3fa0", "#1d6f5c"],
    series: [{ type: "pie", radius: ["46%", "70%"],
      label: { formatter: "{b} {c}" },
      data: s.statusDist.map(d => ({ name: d.status, value: d.count })) }]
  });
});
</script>
</body>
</html>
