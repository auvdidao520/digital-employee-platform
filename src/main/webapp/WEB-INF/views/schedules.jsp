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
<title>定时任务 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/board/schedules" variant="workspace" />
</aside>
<main class="main">
  <div class="topbar"><div><h2>定时任务</h2></div>
</div>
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
      <div class="form-actions"><button class="btn" id="saveSchedule" type="submit"><i data-lucide="check"></i>保存</button>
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
let schedules = [], saving = false, runsVersion = 0, listVersion = 0, runsId = null, editAssigneeOption;
const saveSchedule = document.getElementById("saveSchedule");
const togglePending = new Set(), deletePending = new Set();
function skeleton() {
  schedList.innerHTML = '<div class="sched-list">' + Array.from({length: 2}).map(() =>
    '<div class="sched-row"><div class="sk sk-line" style="width:55%"></div><div class="sk sk-line" style="width:35%"></div></div>').join("") + "</div>";
}
async function load() {
  const version = ++listVersion;
  if (!schedules.length) skeleton();
  try {
    const rows = await scheduleRequest("/api/schedules");
    if (!Array.isArray(rows)) throw Error("返回的定时任务格式无效");
    if (version !== listVersion) return;
    schedules = rows;
    schedList.innerHTML = '<div class="sched-list">' + schedules.map(s => `
      <div class="sched-row">
        <div class="sched-main"><b>\${esc(s.name)}</b>
          <span class="sched-sub">\${esc(PRESET_LABEL[s.preset] || s.preset)} · \${esc(s.cronExpr)}</span>
          <span class="sched-sub">生成任务：\${esc(s.taskTitle)}</span></div>
        <div class="sched-meta"><span>执行人</span><b>\${s.assigneeName ? esc(s.assigneeName) + (s.assigneeArchived ? "（已归档）" : "") : "Router 派单"}</b></div>
        <div class="sched-meta"><span>上次执行</span><b>\${esc(s.lastRunAt || "—")}</b></div>
        <div class="sched-meta"><span>下次执行</span><b>\${esc(s.enabled === 1 ? s.nextRunAt || "—" : "—")}</b></div>
        <label class="switch" title="启用/停用"><input type="checkbox" \${esc(s.enabled === 1 ? "checked" : "")} \${togglePending.has(s.id) ? "disabled" : ""} onchange="toggleSched(\${esc(s.id)}, this.checked, this)"><span></span></label>
        <div class="sched-actions">
          <button class="mini" onclick="showRuns(\${esc(s.id)})"><i data-lucide="history"></i>历史</button>
          <button class="mini" onclick="editSched(\${esc(s.id)})"><i data-lucide="pencil"></i>编辑</button>
          <button class="mini danger" onclick="delSched(\${esc(s.id)})"><i data-lucide="trash-2"></i>删除</button>
        </div>
      </div>`).join("") + "</div>";
    icons(schedList); reveal(document);
  } catch (error) {
    if (version !== listVersion) return;
    if (!schedules.length) schedList.textContent = "定时任务暂不可读取";
    toast("读取定时任务失败：" + error.message);
  }
}
async function scheduleRequest(url, init) {
  const response = await fetch(CTX + url, {cache:"no-store", ...init});
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.code !== 0) throw Error(payload?.msg || "请求未确认");
  return payload.data;
}
const jsonRequest = (method, data) => ({
  method, headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)
});
async function toggleSched(id, enabled, control) {
  const schedule = schedules.find(x => x.id === id);
  if (!schedule || togglePending.has(id)) return;
  togglePending.add(id);
  if (control) control.disabled = true;
  try {
    await scheduleRequest("/api/schedules/" + id + "/toggle", jsonRequest("POST", {enabled}));
    schedule.enabled = enabled ? 1 : 0;
    toast(enabled ? "定时任务已启用" : "定时任务已停用");
  } catch (error) {
    if (control) control.checked = schedule.enabled === 1;
    toast("切换失败：" + error.message);
  } finally {
    togglePending.delete(id);
    if (control) control.disabled = false;
    load();
  }
}
function setAssignee(schedule) {
  const id = schedule.assigneeId == null ? "" : String(schedule.assigneeId);
  editAssigneeOption?.remove();
  editAssigneeOption = null;
  if (id && !Array.from(fAssignee.options).some(option => option.value === id)) {
    editAssigneeOption = document.createElement("option");
    editAssigneeOption.value = id;
    editAssigneeOption.textContent = (schedule.assigneeName || "原指派员工") + (schedule.assigneeArchived ? "（已归档）" : "");
    fAssignee.appendChild(editAssigneeOption);
  }
  fAssignee.value = id;
}
function editSched(id) {
  if (saving) return;
  const s = schedules.find(x => x.id === id);
  if (!s) return;
  fId.value = s.id; fName.value = s.name; fPreset.value = s.preset || "CUSTOM";
  fCron.value = s.cronExpr || ""; fTitle.value = s.taskTitle; fContent.value = s.taskContent || "";
  fSkill.value = s.requiredSkill || "";
  setAssignee(s);
  cronField.style.display = fPreset.value === "CUSTOM" ? "" : "none";
  formTitle.textContent = "编辑定时任务 · " + s.name;
  window.scrollTo({top:0, behavior:"smooth"});
}
async function delSched(id) {
  if (deletePending.has(id) || !confirm("确认删除该定时任务定义？已生成的任务不受影响。")) return;
  deletePending.add(id);
  try {
    await scheduleRequest("/api/schedules/" + id, {method:"DELETE"});
    if (runsId === id) {
      ++runsVersion;
      runsId = null;
      runsPanel.style.display = "none";
    }
    if (!saving && String(fId.value) === String(id)) resetForm();
    toast("定时任务已删除");
    load();
  } catch (error) {
    toast("删除失败：" + error.message);
  } finally { deletePending.delete(id); }
}
async function showRuns(id) {
  const s = schedules.find(x => x.id === id);
  if (!s) return;
  const version = ++runsVersion;
  runsId = id;
  runsTitle.textContent = "执行历史 · " + s.name;
  runsList.textContent = "正在读取执行历史…";
  runsPanel.style.display = "";
  runsPanel.scrollIntoView({behavior:"smooth"});
  try {
    const runs = await scheduleRequest("/api/schedules/" + id + "/runs");
    if (!Array.isArray(runs)) throw Error("返回的历史格式无效");
    if (version !== runsVersion) return;
    runsList.innerHTML = runs.length ? runs.map(r =>
      `<div class="run-row"><span>\${esc(r.runTime)}</span><span>\${esc(r.taskId ? "任务 #" + r.taskId : "—")}</span><span>\${esc(r.result || "")}</span></div>`).join("")
      : '<div class="run-row"><span>暂无执行记录</span></div>';
  } catch (error) {
    if (version === runsVersion) runsList.textContent = "执行历史暂不可读取：" + error.message;
  }
}
function resetForm() {
  schedForm.reset();
  fId.value = "";
  setAssignee({});
  cronField.style.display = "none";
  formTitle.textContent = "新建定时任务";
}
fPreset.onchange = () => { cronField.style.display = fPreset.value === "CUSTOM" ? "" : "none"; };
resetBtn.onclick = () => { if (!saving) resetForm(); };
schedForm.onsubmit = async ev => {
  ev.preventDefault();
  if (saving) return;
  saving = true;
  saveSchedule.disabled = true;
  try {
    const body = {name:fName.value, preset:fPreset.value, cronExpr:fCron.value,
      taskTitle:fTitle.value, taskContent:fContent.value, requiredSkill:fSkill.value,
      assigneeId:fAssignee.value ? Number(fAssignee.value) : null};
    const id = fId.value;
    // 快照已提交内容：等待回执期间的新改动不能被成功回调清空（Issue #327）
    const submitted = JSON.stringify([id, fName.value, fPreset.value, fCron.value,
      fTitle.value, fContent.value, fSkill.value, fAssignee.value]);
    await scheduleRequest("/api/schedules" + (id ? "/" + id : ""), jsonRequest(id ? "PUT" : "POST", body));
    const current = JSON.stringify([fId.value, fName.value, fPreset.value, fCron.value,
      fTitle.value, fContent.value, fSkill.value, fAssignee.value]);
    if (current === submitted) {
      toast(id ? "定时任务已保存" : "定时任务已创建");
      resetForm();
    } else {
      toast((id ? "定时任务已保存" : "定时任务已创建") + "，表单中有未保存的新改动");
    }
    load();
  } catch (error) {
    toast("保存失败：" + error.message);
  } finally {
    saving = false;
    saveSchedule.disabled = false;
  }
};
scheduleRequest("/api/employees").then(rows => {
  if (!Array.isArray(rows)) throw Error("返回的员工格式无效");
  const selected = fAssignee.value;
  const assignment = editAssigneeOption?.value;
  rows.forEach(e => {
    const o = document.createElement("option");
    o.value = String(e.id);
    o.textContent = e.name + " · " + e.roleType;
    fAssignee.appendChild(o);
  });
  if (assignment && rows.some(e => String(e.id) === assignment)) {
    editAssigneeOption.remove();
    editAssigneeOption = null;
  }
  fAssignee.value = selected;
}).catch(() => toast("员工列表暂不可读取；所选的原指派人未更改"));
load();
</script>
</body>
</html>
