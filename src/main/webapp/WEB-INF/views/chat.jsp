<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>会话 · 数字员工协作与绩效平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<div class="chat-shell">
  <aside class="sess-col">
    <div class="sess-brand">
      <h1>数字员工平台</h1>
      <div class="leader-row">
        <span class="avatar"><i data-lucide="bot"></i></span>
        <div><b>数字领导</b><span>派单 · 跟进 · 汇报</span></div>
        <span class="dot-on"></span>
      </div>
      <button class="btn" style="width:100%" onclick="showNew()"><i data-lucide="plus"></i>新建会话</button>
    </div>
    <div class="sess-list" id="sessList">
      <div class="skel skel-sess"></div><div class="skel skel-sess"></div><div class="skel skel-sess"></div><div class="skel skel-sess"></div>
    </div>
    <nav class="sess-nav">
      <a href="${ctx}/chat" class="active"><i data-lucide="message-square"></i>会话</a>
      <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>数据总览</a>
    <div class="nav-group">看板</div>
    <a href="${ctx}/board/employees"><i data-lucide="users"></i>员工状态</a>
    <a href="${ctx}/board/schedules"><i data-lucide="alarm-clock"></i>定时任务</a>
    <a href="${ctx}/board/knowledge"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    
      <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
      <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
      
      <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
      <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
    </nav>
  </aside>
  <section class="chat-main">
    <header class="chat-head" id="chatHead">
      <h2 id="headTitle">会话</h2>
      <span id="headBadge"></span>
      <div class="progress-wrap" id="headProg" style="display:none"><div class="progress-track"><div class="pbar-fill" id="headProgFill"></div></div></div>
      <span style="flex:1"></span>
      <a class="btn secondary mini" id="headDetail" href="#" style="display:none"><i data-lucide="list-checks"></i>协作记录</a>
      <span class="userchip">${fn:escapeXml(sessionScope.loginUser.realName)} · ${fn:escapeXml(sessionScope.loginUser.role)}</span>
    </header>
    <div class="chat-flow" id="chatFlow"></div>
    <div class="composer" id="composer" style="display:none">
      <div class="composer-box">
        <textarea id="composerInput" rows="1" placeholder="给数字领导发消息…"></textarea>
        <button class="send-btn" id="sendBtn" title="发送"><i data-lucide="send"></i></button>
      </div>
    </div>
  </section>
</div>
<div class="toast" id="toast"></div>
<%-- 服务端值只经隐藏 DOM 节点传递，脚本以 textContent 读取真实字符串：
     fn:escapeXml 是 HTML 上下文转义，不能当 JavaScript 字符串编码使用（CR #75-2） --%>
<span id="bootCtx" hidden>${fn:escapeXml(ctx)}</span>
<span id="bootMe" hidden>${fn:escapeXml(sessionScope.loginUser.realName)}</span>
<script>
const CTX = document.getElementById("bootCtx").textContent;
const ME = document.getElementById("bootMe").textContent;
const STATUS_CLASS = {"待派发":"t-pending","待接单":"t-wait","执行中":"t-doing","待审核":"t-review","已完成":"t-done"};
const STAGE = {"待派发":20,"待接单":40,"执行中":60,"待审核":80,"已完成":100};
let currentId = null, currentTask = null, homeMode = true;
let lastMsgCount = 0;

async function api(path, opts) {
  const r = await fetch(CTX + path, opts);
  const j = await r.json();
  if (j.code !== 0) throw new Error(j.msg || "请求失败");
  return j.data;
}
function badge(st) { return '<span class="tag ' + (STATUS_CLASS[st] || "") + '">' + esc(st) + '</span>'; }

async function loadSessions(selectId) {
  const list = await api("/api/tasks");
  const box = document.getElementById("sessList");
  if (!list.length) { box.innerHTML = '<div class="empty">暂无会话</div>'; showHome(list); return; }
  box.innerHTML = list.map(t =>
    '<div class="sess-item' + (t.id === currentId ? " on" : "") + '" data-id="' + t.id + '" onclick="openTask(' + t.id + ')">' +
    '<div class="t">' + esc(t.title) + '</div>' +
    '<div class="m"><span class="sum">' + esc(t.content || "") + '</span>' +
    (t.status === "待审核" ? '<span class="tag t-review">待你审核</span>' : '<span class="tm">' + esc(t.createTime ? t.createTime.substring(5) : "") + '</span>') + '</div></div>').join("");
  icons(box);
  if (selectId) { openTask(selectId); return; }
  const q = new URLSearchParams(location.search).get("task");
  if (q) { openTask(Number(q)); return; }
  showHome(list);
}

function showHome(list) {
  homeMode = true; currentId = null; currentTask = null;
  document.querySelectorAll(".sess-item").forEach(el => el.classList.remove("on"));
  document.getElementById("headTitle").textContent = "数字领导";
  document.getElementById("headBadge").innerHTML = "";
  document.getElementById("headProg").style.display = "none";
  document.getElementById("headDetail").style.display = "none";
  const n = st => list.filter(t => t.status === st).length;
  const review = list.filter(t => t.status === "待审核");
  let html = msgHtml("bot", "数字领导", '<div class="bubble">你好，我是数字领导。把新需求直接发给我，我来拆解并派给合适的数字员工；进行中的任务点左侧会话跟进。</div>');
  html += msgHtml("bot", "数字领导", '<div class="bubble">当前进度：执行中 ' + n("执行中") + ' 项 · 待审核 ' + n("待审核") + ' 项 · 已完成 ' + n("已完成") + ' 项。</div>');
  if (review.length) html += msgHtml("bot", "数字领导", '<div class="bubble">待你审核：' + review.map(t => esc(t.title)).join("、") + '</div>');
  const flow = document.getElementById("chatFlow");
  flow.innerHTML = html;
  icons(flow);
  document.getElementById("composer").style.display = "block";
}

function msgHtml(kind, meta, inner) {
  const av = kind === "worker" ? '<span class="avatar worker"><i data-lucide="briefcase"></i></span>'
           : kind === "me" ? '' : '<span class="avatar"><i data-lucide="bot"></i></span>';
  return '<div class="msg ' + kind + '">' + av + '<div class="body"><div class="meta">' + meta + '</div>' + inner + '</div></div>';
}

async function openTask(id) {
  homeMode = false;
  currentId = id;
  document.querySelectorAll(".sess-item").forEach(el => el.classList.toggle("on", Number(el.dataset.id) === id));
  const flow = document.getElementById("chatFlow");
  flow.innerHTML = '<div class="skel skel-bubble" style="width:46%"></div><div class="skel skel-bubble" style="width:62%"></div><div class="skel skel-bubble" style="width:38%"></div>';
  document.getElementById("composer").style.display = "none";
  const d = await api("/api/tasks/" + id);
  const t = d.task; currentTask = t;
  document.getElementById("headTitle").textContent = t.title;
  document.getElementById("headBadge").innerHTML = badge(t.status);
  const prog = document.getElementById("headProg");
  prog.style.display = "block";
  const detail = document.getElementById("headDetail");
  detail.style.display = "inline-flex"; detail.href = CTX + "/task/detail/" + id;

  const msgs = [];
  (d.steps || []).forEach(s => msgs.push({ time: s.stepTime, kind: s.content.indexOf("Router 派单") === 0 ? "dispatch" : "step", text: s.content, source: s.source }));
  (d.comments || []).forEach(c => msgs.push({ time: c.createTime, kind: "comment", author: c.authorName, text: c.content }));
  msgs.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

  let html = "";
  msgs.forEach(m => {
    if (m.kind === "dispatch") {
      html += msgHtml("bot", "数字领导 · " + esc(m.time),
        '<div class="bubble" style="padding:0;background:transparent;border:none;box-shadow:none"><div class="dispatch-card">' +
        '<div class="dc-t"><i data-lucide="send"></i>派单确认</div><p>' + esc(m.text) + '</p>' +
        '<div class="dc-m"><span class="tag t-doing">' + esc(t.assigneeName || "待派单") + '</span><span id="dcStatus">' + badge(t.status) + '</span></div></div></div>');
    } else if (m.kind === "step") {
      html += msgHtml("step", "数字领导 · 进度同步 · " + esc(m.time) + (m.source ? ' · <span class="tag src">来源：' + esc(m.source) + '</span>' : ""),
        '<div class="bubble">' + esc(m.text) + '</div>');
    } else if (m.author === ME) {
      html += msgHtml("me", esc(m.time), '<div class="bubble">' + esc(m.text) + '</div>');
    } else if (m.author === t.assigneeName) {
      html += msgHtml("worker", esc(m.author) + " · " + esc(m.time), '<div class="bubble">' + esc(m.text) + '</div>');
    } else {
      html += msgHtml("bot", esc(m.author) + " · " + esc(m.time), '<div class="bubble">' + esc(m.text) + '</div>');
    }
  });
  if (t.deliverable) {
    html += msgHtml("bot", "数字领导 · 结果汇报",
      '<div class="bubble" style="padding:0;background:transparent;border:none;box-shadow:none"><div class="dispatch-card">' +
      '<div class="dc-t"><i data-lucide="badge-check"></i>产出物</div><p>' + esc(t.deliverable) + '</p></div></div>');
  }
  if (d.performance) {
    const p = d.performance;
    html += msgHtml("bot", "数字领导 · 绩效汇报 · " + esc(p.settleTime || ""),
      '<div class="bubble" style="padding:0;background:transparent;border:none;box-shadow:none"><div class="score-card">' +
      '<div><div class="big">' + p.totalScore + '</div></div>' +
      '<div class="dims">质量 ' + p.qualityScore + ' · 效率 ' + p.efficiencyScore + '<br>业务 ' + p.businessScore + ' · 合规 ' + p.complianceScore + ' · 成本 ' + p.costScore + '</div></div></div>');
  }
  lastMsgCount = msgs.length;
  flow.innerHTML = html || '<div class="empty">暂无消息</div>';
  icons(flow);
  requestAnimationFrame(() => { document.getElementById("headProgFill").style.width = (STAGE[t.status] || 0) + "%"; });
  document.getElementById("composer").style.display = "block";
  flow.scrollTop = flow.scrollHeight;
}

function showNew() {
  currentId = null; currentTask = null;
  document.querySelectorAll(".sess-item").forEach(el => el.classList.remove("on"));
  document.getElementById("headTitle").textContent = "新建会话";
  document.getElementById("headBadge").innerHTML = "";
  document.getElementById("headProg").style.display = "none";
  document.getElementById("headDetail").style.display = "none";
  document.getElementById("composer").style.display = "none";
  document.getElementById("chatFlow").innerHTML =
    '<div class="new-sess rv"><h3>向数字领导交代需求</h3>' +
    '<div class="field" style="margin-bottom:12px"><label>任务标题</label><input id="nTitle" placeholder="如：订单服务代码审查"></div>' +
    '<div class="field" style="margin-bottom:12px"><label>需求说明</label><textarea id="nContent" rows="4" placeholder="把要做的事交代清楚，数字领导会拆解并派单"></textarea></div>' +
    '<div class="form-grid">' +
    '<div class="field"><label>所需技能</label><input id="nSkill" placeholder="如：数据汇总"></div>' +
    '<div class="field"><label>优先级</label><select id="nPriority"><option>高</option><option selected>中</option><option>低</option></select></div></div>' +
    '<button class="btn" style="margin-top:16px" onclick="createTask()"><i data-lucide="send"></i>发送给数字领导</button></div>';
  icons(document.getElementById("chatFlow"));
}

async function createTask() {
  const title = document.getElementById("nTitle").value.trim();
  const content = document.getElementById("nContent").value.trim();
  if (!title || !content) { alert("请填写任务标题与需求说明"); return; }
  const id = await api("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: title, content: content, requiredSkill: document.getElementById("nSkill").value.trim(), priority: document.getElementById("nPriority").value }) });
  const reason = await api("/api/tasks/" + id + "/dispatch", { method: "POST" });
  toast("数字领导已派单：" + reason);
  currentId = id;
  await loadSessions(id);
}

function appendBubble(html) {
  const flow = document.getElementById("chatFlow");
  flow.insertAdjacentHTML("beforeend", html);
  icons(flow);
  flow.scrollTop = flow.scrollHeight;
}
function typingBubble() {
  appendBubble(msgHtml("bot", "数字领导", '<div class="bubble"><span class="typing"><i></i><i></i><i></i></span></div>'));
  return document.getElementById("chatFlow").lastElementChild;
}
function streamInto(el, text) {
  return new Promise(done => {
    const bubble = el.querySelector(".bubble");
    bubble.textContent = "";
    let i = 0;
    const timer = setInterval(() => {
      i += 2;
      bubble.textContent = text.slice(0, i);
      document.getElementById("chatFlow").scrollTop = document.getElementById("chatFlow").scrollHeight;
      if (i >= text.length) { clearInterval(timer); done(); }
    }, 16);
  });
}
async function sendComment() {
  const input = document.getElementById("composerInput");
  const text = input.value.trim();
  if (!text) return;
  if (homeMode) {
    input.value = "";
    appendBubble(msgHtml("me", "我 · 刚刚", '<div class="bubble">' + esc(text) + "</div>"));
    const typing = typingBubble();
    try {
      const nid = await api("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: text.slice(0, 30), content: text, requiredSkill: "", priority: "中" }) });
      const reason = await api("/api/tasks/" + nid + "/dispatch", { method: "POST" });
      const reasonText = typeof reason === "string" ? reason
        : ((reason.employeeName ? "派给" + reason.employeeName + "。" : "") + (reason.reason || ""));
      await streamInto(typing, "已收到，我来派单。" + reasonText);
      await loadSessions(nid);
    } catch (e) {
      typing.remove();
      toast(e.message || "派单失败");
    }
    return;
  }
  if (!currentId) return;
  input.value = "";
  appendBubble(msgHtml("me", "我 · 刚刚", '<div class="bubble">' + esc(text) + "</div>"));
  try {
    await api("/api/tasks/" + currentId + "/comments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text }) });
    openTask(currentId);
  } catch (e) {
    toast(e.message || "发送失败");
    openTask(currentId);
  }
}
/* 打开任务时每 30 秒静默同步：仅状态变化时原地更新徽章与进度，消息数变化才重渲染消息流（不整页重载） */
setInterval(async () => {
  if (homeMode || !currentId || !currentTask) return;
  try {
    const d = await api("/api/tasks/" + currentId);
    const count = (d.steps || []).length + (d.comments || []).length;
    if (count !== lastMsgCount) { openTask(currentId); return; }
    if (d.task.status !== currentTask.status) {
      currentTask = d.task;
      document.getElementById("headBadge").innerHTML = badge(d.task.status);
      const dc = document.getElementById("dcStatus");
      if (dc) dc.innerHTML = badge(d.task.status);
      requestAnimationFrame(() => { document.getElementById("headProgFill").style.width = (STAGE[d.task.status] || 0) + "%"; });
    }
  } catch (e) { /* 静默同步失败不打扰用户 */ }
}, 30000);
document.getElementById("sendBtn").addEventListener("click", sendComment);
document.getElementById("composerInput").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendComment(); }
});
loadSessions().catch(e => { document.getElementById("sessList").innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
</script>
</body>
</html>
