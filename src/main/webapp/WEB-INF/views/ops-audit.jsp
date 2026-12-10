<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>审计日志 · 运营控制台</title>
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
    <a href="${ctx}/ops/monitor"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit" class="active"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>审计日志</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <div class="panel rv">
    <table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>结果</th></tr></thead>
    <tbody id="auditBody"><tr><td colspan="5"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr></tbody></table>
  </div>
</main>
<script>
const CTX = "${ctx}";
// 读取失败须与空记录区分：显示错误与重试，不得停留在加载骨架（Issue #294）
function load() {
  auditBody.innerHTML = '<tr><td colspan="5"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr>';
  fetch(CTX + "/api/ops/audit").then(r => r.json()).then(res => {
    if (!Array.isArray(res.data)) throw new Error("bad response");
    auditBody.innerHTML = res.data.map(a =>
      `<tr><td>\${esc(a.createTime ?? "—")}</td><td>\${esc(a.operator)}</td><td>\${esc(a.action)}</td>` +
      `<td>\${esc(a.target ?? "—")}</td><td>\${esc(a.result ?? "—")}</td></tr>`).join("")
      || '<tr><td colspan="5">暂无审计记录</td></tr>';
    reveal(document);
  }).catch(() => {
    auditBody.innerHTML = '<tr><td colspan="5">审计日志读取失败 <button class="tbtn" onclick="load()">重试</button></td></tr>';
    reveal(document);
  });
}
load();
</script>
</body>
</html>
