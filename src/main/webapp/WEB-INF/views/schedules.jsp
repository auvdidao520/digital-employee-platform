<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>定时任务 · 数字员工平台</title>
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
    <div class="nav-group">看板</div>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules" class="active"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar"><div><h2>定时任务</h2></div>
  <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div></div>
  <div class="panel rv"><h3 id="formTitle">新建定时任务</h3>
    <form class="emp-form" id="schedForm">
      <input type="hidden" id="fId">
      <div class="field"><label>名称</label><input id="fName" required placeholder="如 每日代码巡检"></div>
      <div class="field"><label>执行周期</label><select id="fPreset">
        <option value="HOURLY">每小时</option><option value="DAILY" selected>每天 9:00</option>
        <option value="WEEKLY">每周一 9:00</option><option value="CUSTOM">自定义 cron</option></select></div>
      <div class="field" id="cronField" style="display:none"><label>cron 表达式（秒 分 时 日 月 周）</label><input id="fCron" placeholder="0 0 9 * * *"></div>
      <div class="field"><label>任务标题</label><input id="fTitle" required placeholder="触发时生成的任务标题"></div>
      <div class="field"><label>所需技能</label><input id="fSkill" placeholder="静态分析"></div>
      <div class="field"><label>执行人</label><select id="fAssignee"><option value="">Router 自动派单</option></select></div>
      <div class="field" style="grid-column:1/-1"><label>任务内容</label><input id="fContent" placeholder="触发时生成的任务内容"></div>
      <div class="form-actions"><button class="btn" type="submit"><i data-lucide="check"></i>保存</button>
      <button class="btn ghost" type="button" id="resetBtn">清空</button></div>
    </form>
  </div>
  <div id="schedList"></div>
  <div class="panel rv" id="runsPanel" style="display:none"><h3 id="runsTitle">执行历史</h3><div id="runsList"></div></div>
</main>
<script>
const CTX = "${ctx}";
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const PRESET_LABEL = { HOURLY: "每小时", DAILY: "每天 9:00", WEEKLY: "每周一 9:00", CUSTOM: "自定义" };
let schedules = [];
function skeleton() {
  schedList.innerHTML = '<div class="sched-list">' + Array.from({length: 2}).map(() =>
    '<div class="sched-row"><div class="sk sk-line" style="width:55%"></div><div class="sk sk-line" style="width:35%"></div></div>').join("") + "</div>";
}
function load() {
  skeleton();
  fetch(CTX + "/api/schedules").then(r => r.json()).then(res => {
    schedules = res.data || [];
    schedList.innerHTML = '<div class="sched-list">' + schedules.map(s => `
      <div class="sched-row">
        <div class="sched-main"><b>\${esc(s.name)}</b>
          <span class="sched-sub">\${esc(PRESET_LABEL[s.preset] || s.preset)} · \${esc(s.cronExpr)}</span>
          <span class="sched-sub">生成任务：\${esc(s.taskTitle)}</span></div>
        <div class="sched-meta"><span>执行人</span><b>\${esc(s.assigneeName ? esc(s.assigneeName) : "Router 派单")}</b></div>
        <div class="sched-meta"><span>上次执行</span><b>\${esc(s.lastRunAt || "—")}</b></div>
        <div class="sched-meta"><span>下次执行</span><b>\${esc(s.nextRunAt || "—")}</b></div>
        <label class="switch" title="启用/停用"><input type="checkbox" \${esc(s.enabled === 1 ? "checked" : "")} onchange="toggleSched(\${esc(s.id)}, this.checked)"><span></span></label>
        <div class="sched-actions">
          <button class="mini" onclick="showRuns(\${esc(s.id)})"><i data-lucide="history"></i>历史</button>
          <button class="mini" onclick="editSched(\${esc(s.id)})"><i data-lucide="pencil"></i>编辑</button>
          <button class="mini danger" onclick="delSched(\${esc(s.id)})"><i data-lucide="trash-2"></i>删除</button>
        </div>
      </div>`).join("") + "</div>";
    icons(schedList); reveal(document);
  });
}
function toggleSched(id, enabled) {
  fetch(CTX + "/api/schedules/" + id + "/toggle", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); load(); return; }
      toast(enabled ? "定时任务已启用" : "定时任务已停用"); load();
    });
}
function editSched(id) {
  const s = schedules.find(x => x.id === id); if (!s) return;
  fId.value = s.id; fName.value = s.name; fPreset.value = s.preset || "CUSTOM";
  fCron.value = s.cronExpr || ""; fTitle.value = s.taskTitle; fContent.value = s.taskContent || "";
  fSkill.value = s.requiredSkill || ""; fAssignee.value = s.assigneeId || "";
  cronField.style.display = fPreset.value === "CUSTOM" ? "" : "none";
  formTitle.textContent = "编辑定时任务 · " + s.name;
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function delSched(id) {
  if (!confirm("确认删除该定时任务定义？已生成的任务不受影响。")) return;
  fetch(CTX + "/api/schedules/" + id, { method: "DELETE" }).then(() => { toast("定时任务已删除"); load(); });
}
function showRuns(id) {
  const s = schedules.find(x => x.id === id);
  fetch(CTX + "/api/schedules/" + id + "/runs").then(r => r.json()).then(res => {
    const runs = res.data || [];
    runsTitle.textContent = "执行历史 · " + (s ? s.name : "");
    runsList.innerHTML = runs.length ? runs.map(r =>
      `<div class="run-row"><span>\${esc(r.runTime)}</span><span>\${esc(r.taskId ? "任务 #" + r.taskId : "—")}</span><span>\${esc(r.result || "")}</span></div>`).join("")
      : '<div class="run-row"><span>暂无执行记录</span></div>';
    runsPanel.style.display = "";
    runsPanel.scrollIntoView({ behavior: "smooth" });
  });
}
fPreset.onchange = () => { cronField.style.display = fPreset.value === "CUSTOM" ? "" : "none"; };
resetBtn.onclick = () => { schedForm.reset(); fId.value = ""; cronField.style.display = "none"; formTitle.textContent = "新建定时任务"; };
schedForm.onsubmit = ev => {
  ev.preventDefault();
  const body = { name: fName.value, preset: fPreset.value, cronExpr: fCron.value,
    taskTitle: fTitle.value, taskContent: fContent.value, requiredSkill: fSkill.value,
    assigneeId: fAssignee.value ? Number(fAssignee.value) : null, enabled: 1 };
  const id = fId.value;
  fetch(CTX + "/api/schedules" + (id ? "/" + id : ""), { method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg || "保存失败"); return; }
      toast(id ? "定时任务已保存" : "定时任务已创建");
      resetBtn.onclick(); load();
    });
};
fetch(CTX + "/api/employees").then(r => r.json()).then(res => {
  (res.data || []).forEach(e => {
    const o = document.createElement("option"); o.value = e.id; o.textContent = e.name + " · " + e.roleType;
    fAssignee.appendChild(o);
  });
});
load();
</script>
</body>
</html>
