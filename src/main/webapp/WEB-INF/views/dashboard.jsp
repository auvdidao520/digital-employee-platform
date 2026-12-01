<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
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
    <div class="nav-group">看板</div>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>数据总览</h2></div>
    <span class="upd-note" id="updNote"></span>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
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
  <section class="grid2">
    <div class="panel rv"><h3>最新动态</h3><div id="feedList"><div class="skel skel-line"></div><div class="skel skel-line w80"></div><div class="skel skel-line w60"></div></div></div>
    <div class="panel rv"><h3>近 7 日任务量</h3><div id="chartTrend7" class="chart-sm"></div></div>
  </section>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let statusChart = null, trendChart = null;
function stamp() {
  const d = new Date();
  updNote.textContent = "更新于 " + d.toTimeString().slice(0, 8);
}
function renderFeed(tasks) {
  const evs = [];
  tasks.forEach(x => {
    evs.push({ time: x.createTime, tag: "创建", cls: "t-pending", text: "任务创建 · " + x.title });
    if (x.finishTime) evs.push({ time: x.finishTime, tag: "结算", cls: "t-done",
      text: "审核通过并结算 · " + x.title + (x.score != null ? " · 综合 " + x.score : "") });
    else if (x.status === "待审核") evs.push({ time: x.createTime, tag: "待审核", cls: "t-review", text: "已提交待审核 · " + x.title });
  });
  evs.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  feedList.innerHTML = evs.slice(0, 8).map(e =>
    '<div class="feed-row"><span class="ft">' + esc(e.time || "") + '</span><span class="fe tag ' + e.cls + '">' + e.tag + '</span><span>' + esc(e.text) + "</span></div>").join("")
    || '<div class="feed-row"><span>暂无动态</span></div>';
}
function renderTrend(tasks) {
  const days = [], counts = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    days.push(key.slice(5));
    counts.push(tasks.filter(x => (x.createTime || "").slice(0, 10) === key).length);
  }
  if (!trendChart) trendChart = safeChart(document.getElementById("chartTrend7"), {});
  if (trendChart) trendChart.setOption({
    animationDuration: 700, tooltip: {}, grid: { left: 30, right: 12, top: 22, bottom: 24 },
    xAxis: { type: "category", data: days }, yAxis: { type: "value", minInterval: 1 },
    series: [{ type: "bar", data: counts, color: "#0071e3", barWidth: "52%",
      itemStyle: { borderRadius: [5, 5, 0, 0] }, label: { show: true, position: "top" } }]
  });
}
function loadDash() {
  fetch(CTX + "/api/dashboard/summary").then(r => r.json()).then(res => {
    const s = res.data;
    countUp(cEmp, s.employeeCount); countUp(cTask, s.taskCount);
    countUp(cRate, s.finishRate, "%"); countUp(cScore, s.avgScore);
    recentBody.innerHTML = s.recentTasks.map(x =>
      `<tr><td><a class="link" href="${ctx}/task/detail/\${esc(x.id)}">\${esc(x.title)}</a></td><td>\${esc(x.employeeName ?? "—")}</td>` +
      `<td><span class="tag \${esc(STATUS_CLASS[x.status])}">\${esc(x.status)}</span></td><td>\${esc(x.score ?? "—")}</td></tr>`).join("");
    const sk = document.getElementById("skelStatus"); if (sk) sk.remove();
    if (!statusChart) statusChart = safeChart(document.getElementById("chartStatus"), {});
    if (statusChart) statusChart.setOption({
      animationDuration: 700, tooltip: {}, color: ["#8e8e93", "#ff9f0a", "#409cff", "#bf5af2", "#0071e3"],
      series: [{ type: "pie", radius: ["46%", "70%"],
        label: { formatter: "{b} {c}" },
        data: s.statusDist.map(d => ({ name: d.status, value: d.count })) }]
    });
    reveal(document); stamp();
  });
  fetch(CTX + "/api/tasks").then(r => r.json()).then(res => {
    renderFeed(res.data || []); renderTrend(res.data || []);
  });
}
loadDash();
setInterval(loadDash, 30000);
</script>
</body>
</html>
