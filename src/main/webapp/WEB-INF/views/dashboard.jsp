<%@ taglib prefix="dep" tagdir="/WEB-INF/tags" %>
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
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
<script src="${ctx}/assets/vendor/echarts.min.js"></script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/dashboard" variant="workspace" />
  
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>数据总览</h2></div>
    <span class="upd-note" id="updNote"></span>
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
function stamp() {
  const d = new Date();
  updNote.textContent = "更新于 " + d.toTimeString().slice(0, 8);
}
function renderFeed(tasks) {
  const evs = [];
  tasks.forEach(x => {
    evs.push({ time: x.createTime, tag: "创建", cls: "t-pending", text: "任务创建 · " + x.title });
    if (x.finishTime && x.score != null) evs.push({ time: x.finishTime, tag: "结算", cls: "t-done",
      text: "审核通过并结算 · " + x.title + " · 综合 " + x.score });
    else if (x.finishTime) evs.push({ time: x.finishTime, tag: "验收", cls: "t-done",
      text: "审核通过（绩效待结算）· " + x.title });
    else if (x.status === "待审核" && x.submitTime) evs.push({ time: x.submitTime, tag: "待审核", cls: "t-review", text: "已提交待审核 · " + x.title });
  });
  evs.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  feedList.innerHTML = evs.slice(0, 8).map(e =>
    '<div class="feed-row"><span class="ft">' + esc(e.time || "") + '</span><span class="fe tag ' + e.cls + '">' + e.tag + '</span><span>' + esc(e.text) + "</span></div>").join("")
    || '<div class="feed-row"><span>暂无动态</span></div>';
}
function renderTrend(tasks) {
  const days = [], counts = [];
  // 服务端 createTime 是北京时间（GMT+8）字符串，横轴与分桶统一按北京时间日期计算，
  // 与浏览器所在时区无关（Issue #273）；中国无夏令时，固定 +8 偏移即可。
  const beijingNow = new Date(Date.now() + 8 * 3600 * 1000);
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.UTC(beijingNow.getUTCFullYear(), beijingNow.getUTCMonth(), beijingNow.getUTCDate() - i));
    const key = d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
    days.push(key.slice(5));
    // tasks 为 null 表示读取失败、数据未知：柱高留空，不得误显示为 0（Issue #432）。
    counts.push(tasks ? tasks.filter(x => (x.createTime || "").slice(0, 10) === key).length : null);
  }
  safeChart(document.getElementById("chartTrend7"), {
    animationDuration: 700, tooltip: {}, grid: { left: 30, right: 12, top: 22, bottom: 24 },
    xAxis: { type: "category", data: days }, yAxis: { type: "value", minInterval: 1 },
    series: [{ type: "bar", data: counts, color: "#0071e3", barWidth: "52%",
      itemStyle: { borderRadius: [5, 5, 0, 0] }, label: { show: true, position: "top" } }]
  });
}
let dashRequest = 0;
let dashTasksLoaded = false; // 动态/趋势是否已有接口确认过的数据（Issue #432）
function loadDash() {
  // 代次校验（同 #391）：两轮刷新重叠时，较早一轮晚到的成功响应不得覆盖新结果。
  const gen = ++dashRequest;
  fetch(CTX + "/api/dashboard/summary").then(r => r.json()).then(res => {
    if (gen !== dashRequest) return;
    const s = res.data;
    countUp(cEmp, s.employeeCount); countUp(cTask, s.taskCount);
    countUp(cRate, s.finishRate, "%"); countUp(cScore, s.avgScore ?? "暂无");
    recentBody.innerHTML = s.recentTasks.map(x =>
      `<tr><td><a class="link" href="${ctx}/task/detail/\${esc(x.id)}">\${esc(x.title)}</a></td><td>\${esc(x.employeeName ?? "—")}</td>` +
      `<td><span class="tag \${esc(STATUS_CLASS[x.status])}">\${esc(x.status)}</span></td><td>\${esc(x.score ?? "—")}</td></tr>`).join("");
    const sk = document.getElementById("skelStatus"); if (sk) sk.remove();
    safeChart(document.getElementById("chartStatus"), {
      animationDuration: 700, tooltip: {}, color: ["#8e8e93", "#ff9f0a", "#409cff", "#bf5af2", "#0071e3", "#ff6482", "#64d2ff", "#ffd60a", "#ac8e68", "#5e5ce6"],
      series: [{ type: "pie", radius: ["46%", "70%"],
        label: { formatter: "{b} {c}" },
        data: s.statusDist.map(d => ({ name: d.status, value: d.count })) }]
    });
    reveal(document); stamp();
  });
  fetch(CTX + "/api/tasks").then(r => r.json()).then(res => {
    if (gen !== dashRequest) return;
    // 业务失败（code != 0、data=null）不是空列表：不得把动态清空、趋势误报为 0（Issue #432）。
    if (!res || res.code !== 0 || !Array.isArray(res.data)) { tasksUnavailable(); return; }
    dashTasksLoaded = true;
    renderFeed(res.data); renderTrend(res.data);
  }).catch(() => { if (gen === dashRequest) tasksUnavailable(); });
}
function tasksUnavailable() {
  if (dashTasksLoaded) { // 保留上次确认的动态与趋势，仅提示本轮暂不可刷新
    toast("任务动态与近 7 日趋势暂不可刷新，已保留上次数据");
    return;
  }
  // 首次加载即失败：显示未知/重试，只有接口确认空列表才显示 0 与「暂无动态」。
  feedList.innerHTML = '<div class="feed-row"><span>动态读取失败，稍后自动重试</span></div>';
  renderTrend(null);
}
loadDash();
setInterval(loadDash, 30000);
</script>
</body>
</html>
