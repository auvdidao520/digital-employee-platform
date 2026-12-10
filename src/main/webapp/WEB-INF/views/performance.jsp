<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>绩效考核 · 数字员工平台</title>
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
    <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>数据总览</a>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance" class="active"><i data-lucide="trending-up"></i>绩效考核</a>
    
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a><a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>绩效考核</h2></div>
  <span class="upd-note" id="updNote"></span>
</div>
  <div class="panel rv"><h3 id="rankTitle">员工排行榜</h3>
    <table><thead><tr><th>名次</th><th>员工</th><th>岗位</th><th>质量</th><th>效率</th><th>业务</th><th>合规</th><th>成本</th><th>综合分</th></tr></thead>
    <tbody id="rankBody"><tr><td colspan="9"><div class="skel skel-line"></div></td></tr><tr><td colspan="9"><div class="skel skel-line"></div></td></tr><tr><td colspan="9"><div class="skel skel-line"></div></td></tr></tbody></table></div>
  <section class="grid2">
    <div class="panel rv"><h3>个人五维画像</h3><div class="skel skel-chart" id="skelRadar" role="status"></div><div id="chartRadar" class="chart-lg" hidden></div></div>
    <div class="panel rv"><h3>绩效趋势（历次结算综合分）</h3><div class="skel skel-chart" id="skelTrend" role="status"></div><div id="chartTrend" class="chart-lg" hidden></div></div>
  </section>
</main>
<script>
const CTX = "${ctx}";
let ranking = [], selId = null;
let deltas = {}, detailsById = new Map(), selectedRequest = 0, refreshing = false;
// 转义边界：deltaHtml 返回的是可信标记（结构为代码常量、仅插值数字名次差），调用处禁止再 esc，
// 否则标签会被转义成文字；用户数据（姓名/岗位等）才走 esc（CR #75-2）
function deltaHtml(id) {
  const d = deltas[id];
  if (d == null) return '<span class="delta flat">—</span>';
  if (d > 0) return '<span class="delta up">▲' + d + "</span>";
  if (d < 0) return '<span class="delta down">▼' + (-d) + "</span>";
  return '<span class="delta flat">—</span>';
}
function dimCell(v) {
  v = Number.isFinite(Number(v)) ? Math.max(0, Math.min(100, Number(v))) : 0;
  return "<td>" + v + '<div class="dimbar"><i data-w="' + v + '"></i></div></td>';
}
function renderRank(emptyMessage) {
  if (!ranking.length) {
    rankBody.innerHTML = '<tr><td class="empty" colspan="9">' + esc(emptyMessage || "暂无绩效记录") + '</td></tr>';
    return;
  }
  rankBody.innerHTML = ranking.map((e, i) =>
    `<tr class="\${esc(e.employeeId === selId ? "sel" : "")}" style="cursor:pointer" onclick="pick(\${esc(e.employeeId)})"><td>\${esc(i + 1)}\${deltaHtml(e.employeeId)}</td><td><b>\${esc(e.employeeName)}</b>\${e.employeeArchived ? "（已归档）" : ""}</td><td>\${esc(e.employeeRole)}</td>` +
    dimCell(e.qualityScore) + dimCell(e.efficiencyScore) + dimCell(e.businessScore) + dimCell(e.complianceScore) + dimCell(e.costScore) +
    `<td><b style="color:var(--accent)">\${esc(e.totalScore)}</b></td></tr>`).join("");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    rankBody.querySelectorAll(".dimbar i").forEach(b => { b.style.width = b.dataset.w + "%"; });
  }));
}
/** 名次升降：以历次结算综合分（trend）的最新一期与上一期分别排名，差值即升降（数据来自现有绩效记录） */
function computeDeltas(details) {
  const cur = [], prev = [];
  details.forEach(d => {
    const tr = d.trend || [];
    if (!d.employee) return;
    if (tr.length >= 1) cur.push({ id: d.employee.id, v: tr[tr.length - 1] });
    if (tr.length >= 2) prev.push({ id: d.employee.id, v: tr[tr.length - 2] });
  });
  const rankOf = (arr, id) => {
    const s = [...arr].sort((a, b) => b.v - a.v);
    const i = s.findIndex(x => x.id === id);
    return i < 0 ? null : i + 1;
  };
  deltas = {};
  cur.forEach(c => {
    const pr = rankOf(prev, c.id), cr = rankOf(cur, c.id);
    deltas[c.id] = (pr == null || cr == null) ? null : pr - cr;
  });
}
async function fetchPerf(path) {
  const r = await fetch(CTX + path);
  if (!r.ok) throw new Error("请求失败");
  const res = await r.json();
  if (res.code !== 0) throw new Error("请求失败");
  return res.data;
}
function chartState(message, loading = false) {
  for (const [chartId, statusId] of [["chartRadar", "skelRadar"], ["chartTrend", "skelTrend"]]) {
    const chart = document.getElementById(chartId), status = document.getElementById(statusId);
    if (message !== null) {
      window.echarts?.getInstanceByDom(chart)?.dispose();
      delete chart.dataset.themeChart;
      chart.replaceChildren();
    }
    chart.hidden = message !== null;
    status.hidden = message === null;
    status.className = loading ? "skel skel-chart" : "empty";
    status.textContent = loading ? "" : (message || "");
    status.setAttribute("aria-label", loading ? "正在加载绩效" : (message || "绩效状态"));
  }
}
async function pick(id, { showLoading = true } = {}) {
  const request = ++selectedRequest;
  selId = id;
  renderRank();
  if (showLoading) chartState("正在加载绩效", true);
  try {
    const d = await (detailsById.get(id) || fetchPerf("/api/performance/employee/" + id));
    if (request !== selectedRequest) return;
    if (!d?.latest || !d?.employee) {
      chartState("该员工暂无绩效记录");
      return;
    }
    const p = d.latest;
    chartState(null);
    safeChart(document.getElementById("chartRadar"), { animationDuration: 700, tooltip: {}, radar: { indicator: [
      { name: "质量", max: 100 }, { name: "效率", max: 100 }, { name: "业务结果", max: 100 },
      { name: "合规", max: 100 }, { name: "成本", max: 100 }] },
      series: [{ type: "radar", areaStyle: { opacity: .25 }, color: ["#0071e3"],
        data: [{ name: d.employee.name, value: [p.qualityScore, p.efficiencyScore, p.businessScore, p.complianceScore, p.costScore] }] }] });
    safeChart(document.getElementById("chartTrend"), { animationDuration: 700, tooltip: {}, xAxis: { type: "category", data: d.trend.map((_, i) => "第" + (i + 1) + "期") },
      yAxis: { type: "value", min: 60, max: 100 },
      series: [{ type: "line", smooth: true, color: "#0071e3", name: d.employee.name, data: d.trend }] });

  } catch (_) {
    if (request === selectedRequest) chartState("绩效详情加载失败，请稍后重试");
  }
}
function stamp() {
  const d = new Date();
  updNote.textContent = "更新于 " + d.toTimeString().slice(0, 8);
}
async function loadPerf() {
  if (refreshing) return;
  refreshing = true;
  try {
    const [rankResult, ruleResult] = await Promise.allSettled([
      fetchPerf("/api/performance/ranking"), fetchPerf("/api/rules")
    ]);
    const w = ruleResult.status === "fulfilled" ? ruleResult.value : null;
    rankTitle.textContent = w ? "员工排行榜（当前权重：质量 " + w.weightQuality + " · 效率 " + w.weightEfficiency +
      " · 业务 " + w.weightBusiness + " · 合规 " + w.weightCompliance + " · 成本 " + w.weightCost + "）" : "员工排行榜";
    if (rankResult.status !== "fulfilled" || !Array.isArray(rankResult.value)) {
      ++selectedRequest;
      ranking = []; selId = null; detailsById = new Map(); deltas = {};
      renderRank("排行榜加载失败，请稍后重试");
      chartState("绩效数据加载失败，请稍后重试");
      return;
    }
    ranking = rankResult.value;
    deltas = {};
    if (!ranking.length) {
      ++selectedRequest;
      selId = null; detailsById = new Map();
      renderRank(); chartState("暂无绩效记录"); stamp();
      return;
    }
    if (!ranking.some(e => e.employeeId === selId)) selId = null;
    detailsById = new Map(ranking.map(e => [e.employeeId, fetchPerf("/api/performance/employee/" + e.employeeId)]));
    const allDetails = Promise.allSettled(detailsById.values());
    const selected = pick(selId ?? ranking[0].employeeId, { showLoading: selId === null });
    const results = await allDetails;
    computeDeltas(results.filter(x => x.status === "fulfilled" && x.value).map(x => x.value));
    renderRank(); stamp();
    await selected;
  } finally {
    refreshing = false;
    reveal(document);
  }
}
loadPerf();
setInterval(loadPerf, 30000);
</script>
</body>
</html>
