<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>运行监控 · 运营控制台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>运营控制台</h1></div>
  <nav class="nav">
    <a href="${ctx}/ops"><i data-lucide="layout-dashboard"></i>总览</a>
    <a href="${ctx}/ops/accounts"><i data-lucide="users"></i>账号管理</a>
    <a href="${ctx}/ops/spaces"><i data-lucide="boxes"></i>空间管理</a>
    <a href="${ctx}/ops/monitor" class="active"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>运行监控</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <section class="cards">
    <div class="card rv"><div class="label">应用状态</div><div class="num" id="mApp" style="font-size:22px"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">数据库状态</div><div class="num" id="mDb" style="font-size:22px"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">Vika 定时同步</div><div class="num" id="mVika" style="font-size:22px"><div class="skel skel-num"></div></div></div>
    <div class="card rv"><div class="label">检查时间</div><div class="num" id="mTime" style="font-size:16px"><div class="skel skel-num"></div></div></div>
  </section>
  <div class="panel rv"><h3>定时任务最近执行</h3>
    <table><thead><tr><th>任务</th><th>结果</th><th>摘要</th><th>执行时间</th></tr></thead>
    <tbody id="runBody"><tr><td colspan="4"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr></tbody></table>
  </div>
</main>
<script>
const CTX = "${ctx}";
// 读取失败须与加载中区分：指标与记录表都显示失败并可重试（Issue #294）
function load() {
  fetch(CTX + "/api/ops/monitor").then(r => r.json()).then(res => {
    const m = res.data;
    if (!m || !Array.isArray(m.jobRuns)) throw new Error("bad response");
    mApp.textContent = m.serverStatus; mDb.textContent = m.dbStatus;
    mVika.textContent = m.vikaSyncEnabled ? "已启用" : "未启用"; mTime.textContent = m.checkTime;
    // 执行记录不可用与「暂无记录」是两回事，指标照常展示（Issue #345）
    runBody.innerHTML = m.jobRunsAvailable === false
      ? '<tr><td colspan="4">执行记录不可用（数据库异常）</td></tr>'
      : m.jobRuns.map(j =>
      `<tr><td>\${esc(j.jobName)}</td><td><span class="tag \${esc(j.result === "成功" ? "t-done" : "t-wait")}">\${esc(j.result)}</span></td>` +
      `<td>\${esc(j.summary ?? "—")}</td><td>\${esc(j.runTime ?? "—")}</td></tr>`).join("")
      || '<tr><td colspan="4">暂无执行记录</td></tr>';
    reveal(document);
  }).catch(() => {
    mApp.textContent = "读取失败"; mDb.textContent = "读取失败";
    mVika.textContent = "读取失败"; mTime.textContent = "—";
    runBody.innerHTML = '<tr><td colspan="4">运行监控读取失败 <button class="tbtn" onclick="load()">重试</button></td></tr>';
    reveal(document);
  });
}
load();
</script>
</body>
</html>
