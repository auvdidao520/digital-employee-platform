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
<title>智能体管理 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/agent/list" variant="workspace" />
</aside>
<main class="main">
  <div class="topbar"><div><h2>智能体管理</h2></div>
</div>
  <div class="panel rv"><h3 id="formTitle">新建智能体</h3>
    <form class="emp-form" id="empForm">
      <input type="hidden" id="fId">
      <div class="field"><label>名称</label><input id="fName" required></div>
      <div class="field"><label>岗位</label><select id="fRole">
        <option>代码审查</option><option>代码实现</option><option>Bug 修复</option><option>单元测试</option><option>技术文档</option></select></div>
      <div class="field"><label>技能（逗号分隔）</label><input id="fSkills" placeholder="代码审查,静态分析"></div>
      <div class="field"><label>基座模型</label><input id="fModel" value="doubao-seed-1.6"></div>
      <div class="field"><label>Vika 实例标识</label><input id="fVika" placeholder="如 vika-xiaoyan"></div>
      <div class="field"><label>&nbsp;</label><button class="btn" id="empSaveBtn" style="margin-top:0" type="submit"><i data-lucide="save"></i>保 存</button></div>
    </form>
  </div>
  <div class="agent-grid" id="agentGrid">
    <div class="agent-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
    <div class="agent-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
    <div class="agent-card"><div class="skel skel-line w60"></div><div class="skel skel-line"></div><div class="skel skel-line w80"></div></div>
  </div>
</main>
<script>
const CTX = "${ctx}";
const STATUS_TAG = { "运行中": "t-doing", "空闲": "t-pending", "已停用": "t-off" };
let agents = [];
// 读取失败须与空列表区分：退出加载骨架，显示错误与重试（Issue #435）
function load() {
  fetch(CTX + "/api/agents").then(r => r.json()).then(res => {
    if (!Array.isArray(res.data)) throw new Error("bad response");
    agents = res.data;
    agentGrid.innerHTML = agents.map(a => {
      const e = a.employee, c = a.config || {};
      const tools = (c.tools || "").split(",").filter(Boolean);
      return `<div class="agent-card">
        <div class="agent-head"><span class="agent-avatar">\${esc(e.name.slice(0, 1))}</span>
          <div><b>\${esc(e.name)}</b><span>\${esc(e.roleType)} · \${esc(e.baseModel || "—")}</span></div>
          <span class="tag \${esc(STATUS_TAG[e.agentStatus] || "t-pending")}">\${esc(e.agentStatus)}</span></div>
        <div class="skill-tags">\${(e.skills || "").split(",").filter(Boolean).map(s => `<span class="skill-tag">\${esc(s)}</span>`).join("")}</div>
        <div class="agent-stats">
          <div><b>\${esc(e.activeTaskCount)}</b><span>当前任务</span></div>
          <div><b>\${esc(e.todayTaskCount)}</b><span>今日已分配</span></div>
          <div><b>\${esc(e.totalTasks)}</b><span>累计完成</span></div>
          <div><b>\${esc(e.avgScore)}</b><span>平均绩效</span></div>
        </div>
        <div class="agent-cfgline">Vika：\${e.vikaInstance ? "已绑定 " + esc(e.vikaInstance) : "未绑定"}<br>
        工具 \${esc(tools.length)} 个 · 长期记忆 \${esc(c.memoryEnabled ? "开启" : "关闭")} · 并发上限 \${esc(c.concurrencyLimit)} · 每日上限 \${esc(c.dailyTaskLimit)}</div>
        <div class="actions">
          <a class="btn" style="padding:6px 16px;font-size:13px" href="${ctx}/agent/console/\${esc(e.id)}"><i data-lucide="settings-2"></i>控制台</a>
          <button class="mini" onclick="editEmp(\${esc(e.id)})"><i data-lucide="pencil"></i>编辑档案</button>
          <button class="mini" onclick="toggleEnabled(\${esc(e.id)}, \${esc(e.agentStatus !== "已停用")})"><i data-lucide="power"></i>\${esc(e.agentStatus === "已停用" ? "启用" : "停用")}</button>
          <button class="mini danger" onclick="delEmp(\${esc(e.id)})"><i data-lucide="archive"></i>归档</button>
        </div></div>`;
    }).join("") || '<div class="agent-card">暂无智能体</div>';
    icons(agentGrid); reveal(document);
  }).catch(() => {
    agentGrid.innerHTML = '<div class="agent-card">智能体列表暂时不可读 <button class="tbtn" onclick="load()">重试</button></div>';
    reveal(document);
  });
}
function editEmp(id) {
  const a = agents.find(x => x.employee.id === id); if (!a) return;
  const e = a.employee;
  fId.value = e.id; fName.value = e.name;
  // 既有岗位不在预设选项内时先补一个同名 option，否则赋值后 select 变空、保存会清空岗位（#315）
  if (e.roleType && ![...fRole.options].some(o => o.value === e.roleType)) {
    const opt = document.createElement("option");
    opt.value = e.roleType; opt.textContent = e.roleType;
    fRole.appendChild(opt);
  }
  fRole.value = e.roleType;
  fSkills.value = e.skills ?? ""; fModel.value = e.baseModel ?? ""; fVika.value = e.vikaInstance ?? "";
  formTitle.textContent = "编辑智能体 · " + e.name;
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function toggleEnabled(id, currentlyEnabled) {
  fetch(CTX + "/api/agents/" + id + "/activation", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !currentlyEnabled }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      toast(currentlyEnabled ? "智能体已停用" : "智能体已启用"); load();
    });
}
function delEmp(id) {
  if (!confirm("确认归档该智能体？归档后退出在册与派单，其快照、配置与绩效历史保留备查。")) return;
  fetch(CTX + "/api/employees/" + id, { method: "DELETE" })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg || "归档失败"); return; }
      toast("智能体已归档"); load();
    })
    .catch(() => alert("归档请求失败，请检查网络后重试"));
}
let empSaving = false;
empForm.onsubmit = ev => {
  ev.preventDefault();
  if (empSaving) return; // 上一份保存未返回时重复提交会创建两份员工（#383）
  empSaving = true;
  empSaveBtn.disabled = true;
  const body = { name: fName.value, roleType: fRole.value,
                 skills: fSkills.value, baseModel: fModel.value, vikaInstance: fVika.value };
  const id = fId.value;
  fetch(CTX + "/api/employees" + (id ? "/" + id : ""), {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }).then(r => r.json()).then(res => {
    if (res.code !== 0) { alert(res.msg || "保存失败"); return; }
    toast(id ? "智能体档案已保存" : "智能体已创建（已按岗位生成默认配置）");
    empForm.reset(); fId.value = ""; fModel.value = "doubao-seed-1.6"; formTitle.textContent = "新建智能体"; load();
  }).catch(() => alert("保存请求失败，请检查网络后重试"))
    .finally(() => { empSaving = false; empSaveBtn.disabled = false; });
};
load();
</script>
</body>
</html>
