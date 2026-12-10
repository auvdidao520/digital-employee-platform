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
<title>任务协作 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/task/list" variant="workspace" />
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>任务协作</h2></div>
</div>
  <div class="panel rv"><h3>发布任务</h3>
    <form class="pub" id="pubForm">
      <div class="field"><label>标题</label><input id="pTitle" required></div>
      <div class="field"><label>优先级</label><select id="pPriority"><option>高</option><option selected>中</option><option>低</option></select></div>
      <div class="field"><label>所需技能</label><input id="pSkill" placeholder="如：代码审查"></div>
      <div class="field" style="grid-column:span 2"><label>任务说明</label><input id="pContent"></div>
      <div class="field"><label>截止时间（北京时间）</label><input id="pDeadline" type="datetime-local"></div>
      <div class="field"><label>&nbsp;</label><button class="btn" style="margin-top:0" id="pSubmit" type="submit"><i data-lucide="send"></i>发布并自动派单</button></div>
    </form>
  </div>
  <div class="filters" id="filters"></div>
  <p id="legacyWorkNotice" role="status" hidden>原有工单暂不可读取。</p>
  <p id="agentsNotice" role="status" hidden>员工列表暂不可读取，无法更新可指派员工。</p>
  <p id="nativeWorkNotice" role="status" hidden>数字领导工单暂不可读取，原有工单不受影响。</p>
  <div class="panel rv"><table>
    <thead><tr><th>任务</th><th>优先级</th><th>负责员工</th><th>状态</th><th>截止</th><th>得分</th><th>操作</th></tr></thead>
    <tbody id="nativeTaskBody"></tbody>
    <tbody id="taskBody"><tr><td colspan="7"><div class="skel skel-line"></div></td></tr><tr><td colspan="7"><div class="skel skel-line"></div></td></tr><tr><td colspan="7"><div class="skel skel-line"></div></td></tr></tbody>
    <tbody id="taskEmpty" hidden><tr><td colspan="7" style="color:var(--muted)">该状态下暂无任务</td></tr></tbody>
  </table></div>
</main>
<script>
const CTX = "${ctx}";
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done",
  "已派单": "t-wait", "待答复": "t-wait", "执行受阻": "t-pending", "执行失败": "t-pending",
  "已停止": "t-pending", "已关闭": "t-pending", "状态待核对": "t-review", "待核对": "t-review" };
const STATUSES = ["全部", "待派发", "待接单", "执行中", "待答复", "待核对", "待审核", "已完成"];
let cur = "全部", tasks = [], agents = [], nativeOrders = [], nativeTimer, nativeLoad = 0, scrolledToOrder = false;
let legacyLoad = 0, legacyReady = false, publishing = false, nativeMarkup = "", legacyMarkup = null;
const nativeWorkNotice = document.getElementById("nativeWorkNotice");
const nativeTaskBody = document.getElementById("nativeTaskBody");
const legacyWorkNotice = document.getElementById("legacyWorkNotice");
const agentsNotice = document.getElementById("agentsNotice");
const taskEmpty = document.getElementById("taskEmpty");
const publishButton = document.getElementById("pSubmit");
const nativeOrderKey = id => /^t[1-9][0-9]{0,15}$/.test(id) ? "native-order-" + id : "";
function renderFilters() {
  filters.innerHTML = STATUSES.map(s =>
    `<button class="\${esc(s === cur ? "on" : "")}" onclick="cur='\${s}';renderFilters();render()">\${s}</button>`).join("");
}
function render() {
  renderNative();
  renderLegacy();
}
function updateEmptyRow() {
  taskEmpty.hidden = !legacyReady || Boolean(nativeMarkup || legacyMarkup);
}
function renderNative() {
  const native = nativeOrders.filter(t => cur === "全部" || t.status === cur).map(t => {
    const key = nativeOrderKey(t.id);
    return key ? '<tr id="' + key + '"><td><a class="link" href="' + CTX + '/chat#' + key + '">' +
      esc(t.title) + '</a></td><td>—</td><td>数字领导派工</td><td><span class="tag ' +
      esc(STATUS_CLASS[t.status] || "") + '">' + esc(t.status) + '</span></td><td>—</td><td>—</td><td>只读</td></tr>' : '';
  }).join("");
  if (nativeMarkup !== native) {
    nativeMarkup = native;
    nativeTaskBody.innerHTML = native;
  }
  updateEmptyRow();
}
function renderLegacy() {
  if (!legacyReady) return;
  const legacy = tasks.filter(t => cur === "全部" || t.status === cur).map(t =>
    `<tr><td><a class="link" href="${ctx}/task/detail/\${esc(t.id)}">\${esc(t.title)}</a></td><td>\${esc(t.priority)}</td>` +
    `<td>\${esc(t.assigneeName ?? "待 Router 派单")}</td><td><span class="tag \${esc(STATUS_CLASS[t.status])}">\${esc(t.status)}</span></td>` +
    `<td>\${esc(t.deadline ?? "—")}</td><td>\${esc(t.score ?? "—")}</td>` +
    `<td>\${t.status === "待派发" ? `<select class="assign-sel" id="assignSel-\${esc(t.id)}">\${agents.map(a => `<option value="\${esc(a.employee.id)}">\${esc(a.employee.name)}</option>`).join("")}</select>
      <button class="mini" onclick="assignTask(\${esc(t.id)})"><i data-lucide="send"></i>指派</button>
      <button class="mini" onclick="dispatch(\${esc(t.id)})"><i data-lucide="sparkles"></i>Router 派单</button>` : ""}</td></tr>`).join("");
  if (legacyMarkup !== legacy) {
    legacyMarkup = legacy;
    taskBody.innerHTML = legacy;
    icons(taskBody);
  }
  updateEmptyRow();
}
async function loadNative() {
  const seq = ++nativeLoad;
  clearTimeout(nativeTimer);
  let delay = 0;
  try {
    const r = await fetch(CTX + "/api/chat/leader", {cache:"no-store"});
    if (seq !== nativeLoad) return;
    if ([401, 403, 404].includes(r.status)) {
      nativeOrders = [];
      nativeWorkNotice.hidden = false;
      renderNative();
      return;
    }
    if (!r.ok) throw Error("无法读取工单");
    const j = await r.json();
    if (seq !== nativeLoad) return;
    if (j.code !== 0 || !Array.isArray(j.data)) throw Error("无法读取工单");
    nativeWorkNotice.hidden = !j.data.some(turn => turn.nativeWorkOrdersUnavailable);
    if (nativeWorkNotice.hidden) nativeOrders = j.data.flatMap(turn => turn.nativeWorkOrders || []).reverse();
    renderNative();
    const key = location.hash.slice(1);
    const target = !scrolledToOrder && /^native-order-t[1-9][0-9]{0,15}$/.test(key) && document.getElementById(key);
    if (target) {
      target.scrollIntoView({block:"nearest"});
      scrolledToOrder = true;
    }
    delay = nativeOrders.some(order => order.active) || !nativeWorkNotice.hidden ? 8000 : 30000;
  } catch {
    if (seq !== nativeLoad) return;
    nativeWorkNotice.hidden = false;
    delay = 8000;
  } finally {
    if (delay && seq === nativeLoad) nativeTimer = setTimeout(loadNative, delay);
  }
}
function load() {
  const seq = ++legacyLoad;
  const getList = async (path, notice, accept) => {
    try {
      const rows = await taskRequest(path);
      if (!Array.isArray(rows)) throw Error("返回数据格式无效");
      if (seq !== legacyLoad) return;
      accept(rows);
      notice.hidden = true;
      renderLegacy();
      reveal(document);
    } catch {
      if (seq !== legacyLoad) return;
      notice.hidden = false;
      updateEmptyRow();
    }
  };
  loadNative();
  return Promise.all([
    getList("/api/tasks", legacyWorkNotice, rows => { tasks = rows; legacyReady = true; }),
    getList("/api/agents", agentsNotice, rows => {
      agents = rows.filter(a => a?.employee && a.employee.agentStatus !== "已停用");
    })
  ]);
}
async function taskRequest(path, init) {
  const response = await fetch(CTX + path, {cache:"no-store", ...init});
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.code !== 0) {
    throw Error(typeof payload?.msg === "string" && payload.msg ? payload.msg : "请求未确认，请稍后重试");
  }
  return payload.data;
}
const jsonPost = body => ({method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
async function assignTask(id) {
  const sel = document.getElementById("assignSel-" + id);
  if (!sel?.value) { toast("暂无可指派的智能体"); return; }
  try {
    const result = await taskRequest("/api/tasks/" + id + "/assign", jsonPost({employeeId:Number(sel.value)}));
    toast("已指派给智能体 " + result.assigneeName + "，配置快照已生成");
    load();
  } catch (error) { toast("指派失败：" + error.message); }
}
const dispatchTask = id => taskRequest("/api/tasks/" + id + "/dispatch", {method:"POST"});
async function dispatch(id) {
  try {
    const result = await dispatchTask(id);
    toast(result.reason);
    load();
  } catch (error) { toast("派单失败：" + error.message); }
}
let publishRequest = null; // { fingerprint, requestId }：同一次发布的重试复用，确认或改稿后作废（Issue #429）
function newPublishRequestId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
pubForm.onsubmit = async ev => {
  ev.preventDefault();
  if (publishing) return;
  publishing = true;
  publishButton.disabled = true;
  try {
    const body = {title:pTitle.value, content:pContent.value, priority:pPriority.value,
      // 截止时间按北京时间墙钟发送（yyyy-MM-dd HH:mm，与后端 Task.deadline 的 GMT+8 约定一致，
      // 存储为 UTC）；不经 Date 换算，避免随浏览器时区漂移、也避免 ISO 字符串被后端拒绝（Issue #419）
      requiredSkill:pSkill.value, deadline:pDeadline.value ? pDeadline.value.slice(0,16).replace("T"," ") : null};
    // 回执丢失后原样重试必须复用同一提交编号，服务端据此取回已创建工单而非再建一张；
    // 表单改过（指纹变化）即视为新发布，换新编号，允许标题/内容相同（Issue #429）
    const fingerprint = JSON.stringify(body);
    if (!publishRequest || publishRequest.fingerprint !== fingerprint) {
      publishRequest = { fingerprint, requestId: newPublishRequestId() };
    }
    body.requestId = publishRequest.requestId;
    // Snapshot submitted values: waiting for creation/dispatch must not let the
    // late receipt wipe a next draft typed into the still-enabled inputs.
    const submitted = [[pTitle,""],[pContent,""],[pPriority,"中"],[pSkill,""],[pDeadline,""]]
      .map(([field,fallback]) => [field, field.value, fallback]);
    const created = await taskRequest("/api/tasks", jsonPost(body));
    if (!Number.isSafeInteger(created?.id) || created.id < 1) throw Error("未能确认任务编号");
    publishRequest = null; // 已确认工单号：下一次发布（含同内容新建另一张）换新编号
    try {
      const result = await dispatchTask(created.id);
      toast(result.reason);
    } catch (error) {
      toast("任务已发布，但自动派单失败。请到列表重试：" + error.message);
    } finally {
      if (submitted.every(([field,value]) => field.value === value)) pubForm.reset();
      else submitted.forEach(([field,value,fallback]) => {
        if (field.value === value) field.value = fallback;
      });
      load();
    }
  } catch (error) {
    toast("发布未确认，可直接重试（不会重复建单）：" + error.message);
  } finally {
    publishing = false;
    publishButton.disabled = false;
  }
};
renderFilters(); load();
</script>
</body>
</html>
