<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>员工工作状态 · 数字员工协作与绩效平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <nav class="nav">
    <a href="${ctx}/chat"><i data-lucide="message-square"></i>会话</a>
    <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>数据总览</a>
    <a href="${ctx}/board/employees" class="active"><i data-lucide="users"></i>员工状态</a>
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
  <div class="topbar"><div><h2>员工工作状态</h2></div>
  <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div></div>
  <div class="board-grid" id="boardGrid">
    <div class="emp-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
    <div class="emp-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
    <div class="emp-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
  </div>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = {"待派发":"t-pending","待接单":"t-wait","执行中":"t-doing","待审核":"t-review","已完成":"t-done"};
const AGENT_TAG = {"空闲":"t-pending","已停用":"t-off"};
const ACTIVE = ["执行中","待接单","待审核"];
async function api(path) {
  const r = await fetch(CTX + path);
  const j = await r.json();
  if (j.code !== 0) throw new Error(j.msg || "请求失败");
  return j.data;
}
function badge(st) { return '<span class="tag ' + (STATUS_CLASS[st] || "") + '">' + esc(st) + '</span>'; }

async function load() {
  const [emps, tasks, agents] = await Promise.all([api("/api/employees"), api("/api/tasks"), api("/api/agents")]);
  const limitOf = {};
  (agents || []).forEach(a => { if (a.employee && a.config) limitOf[a.employee.id] = a.config.concurrencyLimit; });
  const grid = document.getElementById("boardGrid");
  grid.innerHTML = emps.map(e => {
    // 所有占用并发名额的任务均可从卡片进入，徽章优先展示实际执行阶段。
    const mine = tasks.filter(t => t.assigneeId === e.id && ACTIVE.includes(t.status))
      .sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status));
    const status = e.agentStatus === "已停用" ? "已停用" : (mine.length ? mine[0].status : "空闲");
    const limit = limitOf[e.id] || 2;
    const activeCount = e.activeTaskCount || 0;
    const pct = Math.min(100, Math.round(activeCount / limit * 100));
    const cur = mine.length
      ? mine.map(t => '<a class="emp-cur" href="' + CTX + '/task/detail/' + Number(t.id) + '"><span class="ct" title="' + esc(t.title) + '">' + esc(t.title) + '</span>' + badge(t.status) + '<i data-lucide="chevron-right"></i></a>').join("")
      : '<div class="emp-cur none">暂无待处理任务</div>';
    const skills = (e.skills || "").split(",").filter(Boolean).map(s => '<span class="chip">' + esc(s) + '</span>').join("");
    return '<article class="emp-card rv">' +
      '<div class="emp-head"><span class="avatar"><i data-lucide="bot"></i></span>' +
      '<div class="emp-id"><b><a href="' + CTX + '/agent/console/' + Number(e.id) + '" title="打开智能体控制台">' + esc(e.name) + '</a></b><span>' + esc(e.roleType || "") + '</span></div>' +
      '<span class="tag ' + (AGENT_TAG[status] || STATUS_CLASS[status]) + '">' + esc(status) + '</span></div>' +
      '<div class="emp-sec">当前任务</div>' + cur +
      '<div class="emp-load"><div class="emp-load-t"><span>并发占用</span><span>' + activeCount + ' / ' + limit + '</span></div>' +
      '<div class="pbar"><div class="pbar-fill" data-bar="' + pct + '"></div></div></div>' +
      '<div class="emp-stats"><span>今日分配 <b>' + (e.todayTaskCount || 0) + '</b></span><span>累计完成 <b>' + (e.totalTasks || 0) + '</b></span><span>平均绩效 <b>' + (e.avgScore == null ? "—" : e.avgScore) + '</b></span></div>' +
      '<div class="emp-skills">' + skills + '</div></article>';
  }).join("") || '<div class="empty">暂无数字员工</div>';
  icons(grid);
  animateBars(grid);
  reveal(grid);
}
load().catch(e => { document.getElementById("boardGrid").innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
</script>
</body>
</html>
