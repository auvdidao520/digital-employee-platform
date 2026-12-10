<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>任务协作 · 数字员工平台</title>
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
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    <a href="${ctx}/task/list" class="active"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a><a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>任务协作</h2></div>
  <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div></div>
  <div class="panel rv"><h3>发布任务</h3>
    <form class="pub" id="pubForm">
      <div class="field"><label>标题</label><input id="pTitle" required></div>
      <div class="field"><label>优先级</label><select id="pPriority"><option>高</option><option selected>中</option><option>低</option></select></div>
      <div class="field"><label>所需技能</label><input id="pSkill" placeholder="如：代码审查"></div>
      <div class="field" style="grid-column:span 2"><label>任务说明</label><input id="pContent"></div>
      <div class="field"><label>截止时间</label><input id="pDeadline" type="datetime-local"></div>
      <div class="field"><label>&nbsp;</label><button class="btn" style="margin-top:0" type="submit"><i data-lucide="send"></i>发布并自动派单</button></div>
    </form>
  </div>
  <div class="filters" id="filters"></div>
  <p id="nativeWorkNotice" role="status" hidden>数字领导工单暂不可读取，原有工单不受影响。</p>
  <div class="panel rv"><table>
    <thead><tr><th>任务</th><th>优先级</th><th>负责员工</th><th>状态</th><th>截止</th><th>得分</th><th>操作</th></tr></thead>
    <tbody id="taskBody"><tr><td colspan="7"><div class="skel skel-line"></div></td></tr><tr><td colspan="7"><div class="skel skel-line"></div></td></tr><tr><td colspan="7"><div class="skel skel-line"></div></td></tr></tbody></table></div>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
const STATUSES = ["全部", "待派发", "待接单", "执行中", "待审核", "已完成"];
let cur = "全部", tasks = [], agents = [], nativeOrders = [], nativeTimer, nativeLoad = 0;
const nativeWorkNotice = document.getElementById("nativeWorkNotice");
const nativeOrderKey = id => /^t[1-9][0-9]{0,15}$/.test(id) ? "native-order-" + id : "";
function renderFilters() {
  filters.innerHTML = STATUSES.map(s =>
    `<button class="\${esc(s === cur ? "on" : "")}" onclick="cur='\${s}';renderFilters();render()">\${s}</button>`).join("");
}
function render() {
  const rows = tasks.filter(t => cur === "全部" || t.status === cur);
  const native = nativeOrders.filter(t => cur === "全部" || t.status === cur).map(t => {
    const key = nativeOrderKey(t.id);
    return key ? '<tr id="' + key + '"><td><a class="link" href="' + CTX + '/chat#' + key + '">' +
      esc(t.title) + '</a></td><td>—</td><td>数字领导派工</td><td><span class="tag ' +
      esc(STATUS_CLASS[t.status] || "") + '">' + esc(t.status) + '</span></td><td>—</td><td>—</td><td>只读</td></tr>' : '';
  }).join("");
  const legacy = rows.map(t =>
    `<tr><td><a class="link" href="${ctx}/task/detail/\${esc(t.id)}">\${esc(t.title)}</a></td><td>\${esc(t.priority)}</td>` +
    `<td>\${esc(t.assigneeName ?? "待 Router 派单")}</td><td><span class="tag \${esc(STATUS_CLASS[t.status])}">\${esc(t.status)}</span></td>` +
    `<td>\${esc(t.deadline ?? "—")}</td><td>\${esc(t.score ?? "—")}</td>` +
    `<td>\${t.status === "待派发" ? `<select class="assign-sel" id="assignSel-\${esc(t.id)}">\${agents.map(a => `<option value="\${esc(a.employee.id)}">\${esc(a.employee.name)}</option>`).join("")}</select>
      <button class="mini" onclick="assignTask(\${esc(t.id)})"><i data-lucide="send"></i>指派</button>
      <button class="mini" onclick="dispatch(\${esc(t.id)})"><i data-lucide="sparkles"></i>Router 派单</button>` : ""}</td></tr>`).join("");
  taskBody.innerHTML = (native + legacy) ||
    '<tr><td colspan="7" style="color:var(--muted)">该状态下暂无任务</td></tr>';
}
async function loadNative() {
  const seq = ++nativeLoad;
  clearTimeout(nativeTimer);
  try {
    const r = await fetch(CTX + "/api/chat/leader", {cache:"no-store"});
    const j = await r.json();
    if (seq !== nativeLoad) return;
    if (j.code !== 0 || !Array.isArray(j.data)) throw Error("无法读取工单");
    nativeWorkNotice.hidden = !j.data.some(turn => turn.nativeWorkOrdersUnavailable);
    if (nativeWorkNotice.hidden) nativeOrders = j.data.flatMap(turn => turn.nativeWorkOrders || []).reverse();
    render();
    const key = location.hash.slice(1);
    if (seq === 1 && /^native-order-t[1-9][0-9]{0,15}$/.test(key)) document.getElementById(key)?.scrollIntoView({block:"nearest"});
    if (nativeOrders.some(order => order.active) || !nativeWorkNotice.hidden)
      nativeTimer = setTimeout(loadNative, 8000);
  } catch {
    if (seq === nativeLoad) nativeWorkNotice.hidden = false;
  }
}
function load() {
  Promise.all([
    fetch(CTX + "/api/tasks").then(r => r.json()),
    fetch(CTX + "/api/agents").then(r => r.json())
  ]).then(([res, agentRes]) => {
    tasks = res.data;
    agents = (agentRes.data || []).filter(a => a.employee.agentStatus !== "已停用");
    render(); reveal(document);
  }).catch(() => {
    taskBody.insertAdjacentHTML("beforeend", '<tr><td colspan="7">原有工单暂不可读取。</td></tr>');
  });
  loadNative();
}
function assignTask(id) {
  const sel = document.getElementById("assignSel-" + id);
  if (!sel || !sel.value) { alert("暂无可指派的智能体"); return; }
  fetch(CTX + "/api/tasks/" + id + "/assign", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId: Number(sel.value) }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      toast("已指派给智能体 " + res.data.assigneeName + "，配置快照已生成"); load();
    });
}
function dispatch(id) {
  fetch(CTX + "/api/tasks/" + id + "/dispatch", { method: "POST" })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      toast(res.data.reason); load();
    });
}
pubForm.onsubmit = ev => {
  ev.preventDefault();
  const body = { title: pTitle.value, content: pContent.value, priority: pPriority.value,
                 requiredSkill: pSkill.value,
                 deadline: pDeadline.value ? new Date(pDeadline.value).toISOString() : null };
  fetch(CTX + "/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) }).then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      // 发布后立即 Router 自动派单，演示完整链路
      fetch(CTX + "/api/tasks/" + res.data.id + "/dispatch", { method: "POST" })
        .then(r => r.json()).then(d => { if (d.code === 0) toast(d.data.reason); pubForm.reset(); load(); });
    });
};
renderFilters(); load();
</script>
</body>
</html>
