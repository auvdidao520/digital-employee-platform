<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>空间管理 · 运营控制台</title>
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
    <a href="${ctx}/ops/spaces" class="active"><i data-lucide="boxes"></i>空间管理</a>
    <a href="${ctx}/ops/monitor"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>空间管理</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <div class="panel rv">
    <table><thead><tr><th>空间主人</th><th>账号</th><th>数字员工</th><th>任务数</th><th>最近活跃</th><th>账号状态</th></tr></thead>
    <tbody id="spaceBody"><tr><td colspan="6"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr></tbody></table>
  </div>
</main>
<script>
const CTX = "${ctx}";
// 读取失败须与空列表区分：显示错误与重试，不得停留在加载骨架（Issue #294）
function load() {
  spaceBody.innerHTML = '<tr><td colspan="6"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr>';
  fetch(CTX + "/api/ops/spaces").then(r => r.json()).then(res => {
    if (!Array.isArray(res.data)) throw new Error("bad response");
    spaceBody.innerHTML = res.data.map(s =>
      `<tr><td>\${esc(s.ownerName ?? "—")}</td><td>\${esc(s.ownerUsername)}</td><td>\${esc(s.employeeCount)}</td>` +
      `<td>\${esc(s.taskCount)}</td><td>\${esc(s.lastActiveTime ?? "—")}</td>` +
      `<td><span class="tag \${esc(s.accountStatus === "启用" ? "t-done" : "t-pending")}">\${esc(s.accountStatus)}</span></td></tr>`).join("")
      || '<tr><td colspan="6">暂无空间</td></tr>';
    reveal(document);
  }).catch(() => {
    spaceBody.innerHTML = '<tr><td colspan="6">空间列表读取失败 <button class="tbtn" onclick="load()">重试</button></td></tr>';
    reveal(document);
  });
}
load();
</script>
</body>
</html>
