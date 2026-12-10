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
<title>会话 · 数字员工协作与绩效平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<link rel="stylesheet" href="${ctx}/assets/chat-workspace.css?v=20261210-dark-attachments">
<script src="${ctx}/assets/vendor/marked.umd.js"></script>
<script src="${ctx}/assets/vendor/purify.min.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<div class="chat-shell">
  <aside class="sess-col">
    <div class="sess-brand">
      <h1>数字员工平台</h1>
    </div>
    <dep:workspaceNav contextPath="${ctx}" activePath="/chat" variant="chat" />
    <div class="chat-resize" id="leftResize" role="separator" aria-orientation="vertical" aria-label="调整左栏宽度" aria-controls="workspaceSidebar" tabindex="0"></div>
  </aside>
  <section class="chat-main">
    <header class="chat-head" id="chatHead">
      <button id="chatBack" type="button" class="panel-toggle chat-back" aria-label="返回会话" title="返回会话" hidden><i data-lucide="arrow-left" aria-hidden="true"></i></button>
      <h2 id="headTitle" tabindex="-1">会话</h2>
      <span id="headBadge"></span>
      <div class="progress-wrap" id="headProg" style="display:none"><div class="progress-track"><div class="pbar-fill" id="headProgFill"></div></div></div>
      <span style="flex:1"></span>
      <a class="btn secondary mini" id="headDetail" href="#" style="display:none"><i data-lucide="list-checks"></i>协作记录</a>
      <button type="button" class="panel-toggle leader-toggle" id="leaderToggle" aria-controls="leaderPanel" aria-label="展开右侧栏" title="展开右侧栏"><i data-lucide="panel-right"></i></button>
    </header>
    <div class="chat-flow" id="chatFlow"></div>
    <div class="composer" id="composer" style="display:none">
      <div id="chatAttachmentArea" class="chat-attachments" hidden>
        <details id="chatAttachmentList" hidden>
          <summary id="chatAttachmentSummary">已上传附件</summary>
          <ul id="chatAttachmentFiles"></ul>
        </details>
        <p id="chatAttachmentSelection" hidden><span id="chatAttachmentSelectionName"></span>
          <button type="button" class="tbtn" id="chatAttachmentRemove">移除</button>
        </p>
        <p id="chatAttachmentStatus" role="status" aria-live="polite"></p>
        <button type="button" class="tbtn" id="chatAttachmentRetry" hidden>重试附件</button>
      </div>
      <div class="composer-box">
        <label id="chatAttachmentPick" class="panel-toggle chat-attachment-pick" title="上传附件" hidden>
          <i data-lucide="plus" aria-hidden="true"></i>
          <input id="chatAttachmentInput" type="file" aria-label="上传附件">
        </label>
        <textarea id="composerInput" rows="1" maxlength="4000" placeholder="把任务交给数字领导…" aria-label="给数字领导发消息"></textarea>
        <button class="send-btn" id="sendBtn" title="发送" aria-label="发送"><i data-lucide="arrow-up" aria-hidden="true"></i></button>
      </div>
    </div>
  </section>
  <aside class="leader-panel" id="leaderPanel" aria-labelledby="leaderName" hidden>
    <button type="button" class="panel-toggle leader-close" id="leaderClose" aria-label="收起右侧栏" title="收起右侧栏"><i data-lucide="panel-right-close"></i></button>
    <div class="leader-character" id="leaderCharacter" aria-hidden="true">
      <div class="leader-halo"></div>
      <div class="leader-robot"><div class="leader-visor"><span></span><span></span></div></div>
    </div>
    <h2 id="leaderName">数字领导</h2>
    <p class="leader-status" id="leaderStatus" role="status">正在读取会话</p>
    <dl class="leader-work" id="leaderWork" hidden>
      <div><dt>执行中</dt><dd id="leaderDoing">0</dd></div>
      <div><dt>待审核</dt><dd id="leaderReview">0</dd></div>
      <div><dt>已完成</dt><dd id="leaderDone">0</dd></div>
    </dl>
    <h3 class="leader-tickets-title" id="leaderTicketsTitle">工单</h3>
    <div class="sess-list" id="sessList" role="region" aria-labelledby="leaderTicketsTitle">
      <div class="skel skel-sess"></div><div class="skel skel-sess"></div><div class="skel skel-sess"></div><div class="skel skel-sess"></div>
    </div>
    <div class="chat-resize" id="rightResize" role="separator" aria-orientation="vertical" aria-label="调整右栏宽度" aria-controls="leaderPanel" tabindex="0"></div>
  </aside>
</div>
<%-- 服务端值只经隐藏 DOM 节点传递，脚本以 textContent 读取真实字符串：
     fn:escapeXml 是 HTML 上下文转义，不能当 JavaScript 字符串编码使用（CR #75-2） --%>
<span id="bootCtx" hidden>${fn:escapeXml(ctx)}</span>
<span id="bootMe" data-owner="${sessionScope.loginUser.id}" hidden>${fn:escapeXml(sessionScope.loginUser.realName)}</span>
<script>
const CTX = document.getElementById("bootCtx").textContent;
const ME = document.getElementById("bootMe").textContent;
const STATUS_CLASS = {"待派发":"t-pending","待接单":"t-wait","执行中":"t-doing","待审核":"t-review","已完成":"t-done","待核对":"t-review","状态待核对":"t-review","已派单":"t-wait","待答复":"t-wait","执行受阻":"t-pending","执行失败":"t-pending","已停止":"t-pending","已关闭":"t-pending"};
const STAGE = {"待派发":20,"待接单":40,"执行中":60,"待审核":80,"已完成":100,"待核对":70,"待答复":60,"执行受阻":60,"执行失败":0,"已停止":0,"已关闭":0};
let currentId = null, currentTask = null, homeMode = true;
let lastMsgCount = 0;
let pendingLabel = "";
let dispatchBusy = false;
let historyRequest = 0;
let taskRequest = 0; // 工单详情请求代次：同工单重开后，旧响应不得覆盖新渲染
let pollBusy = false; // 静默同步单飞：上一轮未结束不启动下一轮，慢响应不被判旧丢弃
let historyTimer;
let renderedHistory = null;
let undeliveredTurns = new Map();
const retryingUndelivered = new Set();
let visibleNativeOrders = [], nativeOrdersUnavailable = false, legacyOrders = [];
let legacyOrdersUnavailable = false, ticketRequest = 0;
const nativeOrderKey = id => /^t[1-9][0-9]{0,15}$/.test(id) ? "native-order-" + id : "";
const composerInput = document.getElementById("composerInput");
const composerDrafts = new Map();
const submittingComments = new Set();
let composerScope = "home";


const attachmentPick = document.getElementById("chatAttachmentPick");
const attachmentInput = document.getElementById("chatAttachmentInput");
const attachmentArea = document.getElementById("chatAttachmentArea");
const attachmentList = document.getElementById("chatAttachmentList");
const attachmentSelection = document.getElementById("chatAttachmentSelection");
const attachmentSelectionName = document.getElementById("chatAttachmentSelectionName");
const attachmentRemove = document.getElementById("chatAttachmentRemove");
let selectedAttachment = null;
function selectChatAttachment(file) {
  selectedAttachment = file;
  attachmentSelection.hidden = !file;
  attachmentSelectionName.textContent = file ? "待随消息发送：" + file.name : "";
}
attachmentRemove.addEventListener("click", () => selectChatAttachment(null));
const attachmentStatus = document.getElementById("chatAttachmentStatus");
const attachmentRetry = document.getElementById("chatAttachmentRetry");
const attachmentPath = CTX + "/api/chat/attachments";
const attachmentId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
let attachmentAvailable = false, attachmentListUnavailable = false;
let attachmentUploading = false, attachmentListRequest = 0;
function syncAttachmentControls() {
  attachmentArea.hidden = !homeMode || (!attachmentAvailable && !attachmentListUnavailable);
  attachmentPick.hidden = !homeMode || !attachmentAvailable;
  attachmentRetry.hidden = !homeMode || !attachmentListUnavailable;
  attachmentInput.disabled = attachmentUploading || !homeMode || !attachmentAvailable;
}
function clearAttachmentAccess() {
  attachmentAvailable = false;
  attachmentListUnavailable = false;
  attachmentStatus.textContent = "";
  attachmentList.hidden = true;
  document.getElementById("chatAttachmentFiles").replaceChildren();
  document.getElementById("chatAttachmentSummary").textContent = "已上传附件";
  selectChatAttachment(null);
  syncAttachmentControls();
}
function showAttachmentListUnavailable() {
  attachmentAvailable = false;
  attachmentListUnavailable = true;
  if (!attachmentStatus.textContent || attachmentStatus.textContent.includes("附件暂时不可用")) {
    attachmentStatus.textContent = "附件暂时不可用，请稍后重试。";
  }
  syncAttachmentControls();
}
attachmentRetry.addEventListener("click", async () => {
  attachmentRetry.disabled = true;
  try { await updateAttachmentList(); }
  finally { attachmentRetry.disabled = false; }
});
async function updateAttachmentList() {
  const request = ++attachmentListRequest;
  let r;
  try {
    r = await fetch(attachmentPath, {cache:"no-store"});
  } catch {
    if (request === attachmentListRequest) showAttachmentListUnavailable();
    return false;
  }
  if (request !== attachmentListRequest) return false;
  if (r.status === 401 || r.status === 403 ||
      (r.redirected && new URL(r.url).pathname.endsWith("/login"))) {
    clearAttachmentAccess();
    return false;
  }
  if (!r.ok) {
    // 400/404 mean this account/service does not offer attachments; keep the
    // entry closed. 5xx/429 are temporary and get a visible retry instead.
    if (r.status === 400 || r.status === 404) clearAttachmentAccess();
    else showAttachmentListUnavailable();
    return false;
  }
  let data;
  try { data = await r.json(); } catch {
    if (request === attachmentListRequest) showAttachmentListUnavailable();
    return false;
  }
  if (request !== attachmentListRequest) return false;
  if (!Array.isArray(data.files)) {
    showAttachmentListUnavailable();
    return false;
  }
  const files = data.files.filter(f => attachmentId.test(f.id) && typeof f.name === "string");
  const links = files.map(f => {
    const li = document.createElement("li"), link = document.createElement("a");
    link.href = attachmentPath + "/" + f.id;
    link.textContent = f.name;
    li.append(link);
    if (/\.txt$/i.test(f.name) && f.name.length <= 120 && f.size > 0 && f.size <= 4096) {
      const attach = document.createElement("button");
      attach.type = "button";
      attach.className = "tbtn";
      attach.textContent = "附到消息";
      attach.setAttribute("aria-label", "随消息发送：" + f.name);
      attach.addEventListener("click", () => {
        if (!homeMode || pendingLabel) return;
        selectChatAttachment(f);
        attachmentList.open = false;
        composerInput.focus();
      });
      li.append(" ", attach);
    }
    return li;
  });
  document.getElementById("chatAttachmentFiles").replaceChildren(...links);
  document.getElementById("chatAttachmentSummary").textContent = "已上传附件（" + files.length + "）";
  attachmentList.hidden = files.length === 0;
  if (attachmentListUnavailable && attachmentStatus.textContent.includes("附件暂时不可用")) {
    attachmentStatus.textContent = "";
  }
  attachmentListUnavailable = false;
  attachmentAvailable = true;
  syncAttachmentControls();
  return true;
}
attachmentInput.addEventListener("change", async () => {
  const file = attachmentInput.files[0];
  attachmentInput.value = "";
  if (!file || attachmentUploading || !homeMode) return;
  if (!file.size || file.size > 5 * 1024 * 1024) {
    attachmentStatus.textContent = "请选择非空文件，每个最多 5 MiB。";
    return;
  }
  attachmentUploading = true;
  syncAttachmentControls();
  attachmentStatus.textContent = "正在上传…";
  try {
    const form = new FormData();
    form.append("file", file);
    const r = await fetch(attachmentPath, {method:"POST",body:form,cache:"no-store"});
    const saved = await r.json();
    if (!r.ok || !attachmentId.test(saved.id)) {
      const errors = {
        401:"登录已过期，请刷新后重新登录。", 403:"当前账号或来源无权上传。",
        413:"文件超过 5 MiB。", 507:"附件存储已满。", 400:"无法上传此文件，请检查文件名。",
      };
      attachmentStatus.textContent = errors[r.status] || saved.msg || "上传未确认，请先检查已上传的附件再重试。";
      return;
    }
    attachmentStatus.textContent = "已保存，未发送给数字领导。";
    if (await updateAttachmentList().catch(() => false)) {
      attachmentList.open = true;
    } else {
      attachmentStatus.textContent = "已保存，未发送给数字领导。附件列表暂未更新，请勿重复上传。";
    }
  } catch {
    attachmentStatus.textContent = "上传状态未确认，请先检查已上传的附件再重试。";
    updateAttachmentList().catch(() => {});
  } finally {
    attachmentUploading = false;
    syncAttachmentControls();
  }
});

function changeComposerScope(scope) {
  if (scope === composerScope) return;
  if (composerScope !== null && composerInput.value) {
    composerDrafts.set(composerScope, composerInput.value);
  }
  composerScope = scope;
  composerInput.value = composerDrafts.get(scope) || "";
  composerDrafts.delete(scope);
}

function restoreComposerDraft(scope, text) {
  if (scope === composerScope) {
    if (!composerInput.value) composerInput.value = text;
  } else if (!composerDrafts.has(scope)) {
    composerDrafts.set(scope, text);
  }
}

const leaderPanel = document.getElementById("leaderPanel");
const leaderToggle = document.getElementById("leaderToggle");
const leaderClose = document.getElementById("leaderClose");

function setLeaderPanel(open) {
  leaderPanel.hidden = !open;
  leaderToggle.hidden = open;
  leaderToggle.setAttribute("aria-expanded", String(open));
}
const wideChat = matchMedia("(min-width: 1081px)");
setLeaderPanel(wideChat.matches);
wideChat.addEventListener("change", event => setLeaderPanel(event.matches));
function closeLeaderPanel() {
  setLeaderPanel(false);
  leaderToggle.focus();
}
leaderToggle.addEventListener("click", () => {
  setLeaderPanel(true);
  leaderClose.focus();
});
leaderClose.addEventListener("click", closeLeaderPanel);
leaderPanel.addEventListener("keydown", event => {
  if (event.key === "Escape") closeLeaderPanel();
});

function selectTask(id) {
  if (!Number.isSafeInteger(id) || id < 1) return;
  if (!wideChat.matches) setLeaderPanel(false);
  openTask(id);
  document.getElementById("headTitle").focus({preventScroll:true});
}
document.getElementById("sessList").addEventListener("click", event => {
  const ticket = event.target.closest(".sess-item[data-id]");
  if (ticket) selectTask(Number(ticket.dataset.id));
});
document.getElementById("chatBack").addEventListener("click", () => {
  showHome();
  document.getElementById("headTitle").focus({preventScroll:true});
});
document.getElementById("chatFlow").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || !homeMode) return;
  if (button.dataset.chatOrder) return selectTask(Number(button.dataset.chatOrder));
  if (button.dataset.undeliveredRetry) return retryUndelivered(button.dataset.undeliveredRetry, button);
  const draft = STARTERS.find(starter => starter.id === button.dataset.starter)?.draft;
  if (!draft) return;
  if (!composerInput.value.trim()) composerInput.value = draft;
  composerInput.focus();
});

// 分隔线沿指针方向移动，宽度上下限为中间会话保留阅读空间。
function setupPanelResize(id, direction, minWidth, maxWidth, defaultWidth) {
  const handle = document.getElementById(id);
  const panel = handle.parentElement;
  const shell = panel.closest(".chat-shell");
  const storageKey = "dep.chatWidth." + id;
  let width = defaultWidth;
  let drag = null;

  function resize(value) {
    width = Math.min(maxWidth, Math.max(minWidth, Math.round(value)));
    panel.style.setProperty("--panel-width", width + "px");
    handle.setAttribute("aria-valuenow", width);
    handle.setAttribute("aria-valuetext", width + " 像素");
  }

  function saveWidth() {
    try { localStorage.setItem(storageKey, String(width)); } catch (e) { /* 当前会话仍可调整 */ }
  }

  handle.setAttribute("aria-valuemin", minWidth);
  handle.setAttribute("aria-valuemax", maxWidth);
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (saved > 0 && Number.isFinite(saved)) width = saved;
  } catch (e) { /* 使用默认宽度 */ }
  resize(width);

  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, width };
    shell.classList.add("is-resizing");
  });

  handle.addEventListener("pointermove", event => {
    if (drag && drag.id === event.pointerId) resize(drag.width + direction * (event.clientX - drag.x));
  });

  handle.addEventListener("lostpointercapture", event => {
    if (!drag || drag.id !== event.pointerId) return;
    drag = null;
    shell.classList.remove("is-resizing");
    saveWidth();
  });

  handle.addEventListener("keydown", event => {
    const values = {
      ArrowLeft: width - direction * 16,
      ArrowRight: width + direction * 16,
      Home: minWidth,
      End: maxWidth
    };
    if (!Object.hasOwn(values, event.key)) return;
    event.preventDefault();
    resize(values[event.key]);
    saveWidth();
  });
}

setupPanelResize("leftResize", 1, 176, 320, 228);
setupPanelResize("rightResize", -1, 256, 420, 304);

// 形象在等待回复时显示忙碌，任务阶段来自当前工单。
function updateLeaderStatus() {
  document.getElementById("leaderCharacter").classList.toggle("is-working", Boolean(pendingLabel));
  const text = pendingLabel || (currentTask ? "当前任务 · " + currentTask.status
    : currentId ? "正在读取任务" : "可接收消息");
  document.getElementById("leaderStatus").textContent = text;
}

function updateLeaderWork(tasks) {
  const metrics = { "执行中": "leaderDoing", "待审核": "leaderReview", "已完成": "leaderDone" };
  Object.entries(metrics).forEach(([status, id]) => {
    document.getElementById(id).textContent = tasks.filter(t => t.status === status).length;
  });
  document.getElementById("leaderWork").hidden = false;
}

async function api(path, opts) {
  const r = await fetch(CTX + path, opts);
  if (r.redirected && new URL(r.url).pathname.endsWith("/login")) throw new Error("登录已过期，请刷新页面重新登录");
  const j = await r.json();
  if (j.code !== 0) throw new Error(j.msg || "请求失败");
  return j.data;
}
function badge(st) { return '<span class="tag ' + (STATUS_CLASS[st] || "") + '">' + esc(st) + '</span>'; }

async function refreshTickets() {
  const request = ++ticketRequest;
  try {
    const rows = await api("/api/tasks");
    if (!Array.isArray(rows)) throw Error("原有工单数据格式无效");
    if (request !== ticketRequest) return;
    legacyOrders = rows;
    legacyOrdersUnavailable = false;
  } catch {
    if (request !== ticketRequest) return;
    legacyOrdersUnavailable = true;
  }
  renderTickets();
}
function renderTickets() {
  const list = legacyOrders;
  updateLeaderWork(list.concat(visibleNativeOrders));
  const box = document.getElementById("sessList");
  const native = visibleNativeOrders.map(t => {
    const key = nativeOrderKey(t.id);
    return key ? '<a class="sess-item" data-native-order="' + key + '" href="' + CTX + '/chat#' + key + '">' +
      '<span class="t">' + esc(t.title) + '</span><span class="m">' + badge(t.status) + '</span></a>' : '';
  }).join("");
  const notice = (nativeOrdersUnavailable ? '<div class="empty" role="status">数字领导工单暂不可读取</div>' : "") +
    (legacyOrdersUnavailable ? '<div class="empty" role="status">原有工单暂不可读取</div>' : "");
  const legacy = list.map(t =>
    '<button type="button" class="sess-item' + (t.id === currentId ? " on" : "") + '" data-id="' + t.id + '">' +
    '<span class="t">' + esc(t.title) + '</span>' +
    '<span class="m"><span class="sum">' + esc(t.content || "") + '</span>' +
    (t.status === "待审核" ? '<span class="tag t-review">待你审核</span>' : t.nativeStage ? badge(t.status) : '<span class="tm">' + esc(t.createTime ? t.createTime.substring(5) : "") + '</span>') + '</span></button>').join("");
  const markup = (native + legacy + notice) || '<div class="empty">暂无工单</div>';
  if (box._workOrderMarkup !== markup) {
    box._workOrderMarkup = markup;
    box.innerHTML = markup;
    icons(box);
  }
}

async function loadSessions(selectId) {
  refreshTickets().catch(() => {});
  if (selectId) return openTask(selectId);
  const q = new URLSearchParams(location.search).get("task");
  if (q) return openTask(Number(q));
  showHome();
}

function showHome() {
  changeComposerScope("home");
  taskRequest++;
  homeMode = true; currentId = null; currentTask = null;
  syncAttachmentControls();
  updateAttachmentList().catch(() => {});
  document.getElementById("chatBack").hidden = true;
  document.querySelectorAll(".sess-item").forEach(el => el.classList.remove("on"));
  document.getElementById("headTitle").textContent = "数字领导";
  document.getElementById("headBadge").innerHTML = "";
  document.getElementById("headProg").style.display = "none";
  document.getElementById("headDetail").style.display = "none";
  updateLeaderStatus();
  const flow = document.getElementById("chatFlow");
  const composer = document.getElementById("composer");
  renderedHistory = null;
  flow.innerHTML = '<div class="empty" role="status">正在加载会话…</div>';
  composer.style.display = "none";
  refreshHomeHistory(true);
}

async function refreshHomeHistory(followLatest) {
  const version = ++historyRequest;
  clearTimeout(historyTimer);
  const flow = document.getElementById("chatFlow");
  try {
    const turns = await api("/api/chat/leader");
    if (version !== historyRequest || !homeMode) return;
    const scrollTop = flow.scrollTop;
    undeliveredTurns = new Map(turns
      .filter(turn => turn.status === "undelivered" &&
        /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(turn.requestId || ""))
      .map(turn => [turn.requestId, turn]));
    nativeOrdersUnavailable = turns.some(turn => turn.nativeWorkOrdersUnavailable);
    if (!nativeOrdersUnavailable) visibleNativeOrders = turns.flatMap(turn => turn.nativeWorkOrders || []).reverse();
    let waiting = false;
    const markup = turns.map(turn => {
      const user = textMessage("me", "我", leaderMessageText(turn.user, turn.attachmentName));
      if (turn.status === "pending") {
        waiting = true;
        return user + waitingMessage();
      }
      const response = turn.status === "failed"
        ? textMessage("bot", "回复失败", turn.assistant)
        : leaderTurn(turn);
      return user + response;
    }).join("") || welcomeMessage();
    if (renderedHistory !== markup) {
      const focus = document.activeElement;
      const focusOrder = focus?.closest("details.chat-order")?.dataset.orderId;
      const nativeFocus = focus?.matches(".chat-order a.link") &&
        focus.closest(".chat-order[id]")?.id;
      const nativeKey = nativeFocus && /^native-order-t[1-9][0-9]{0,15}$/.test(nativeFocus) ? nativeFocus : null;
      const onAction = focus?.classList.contains("chat-order-action");
      const opened = new Set(Array.from(flow.querySelectorAll(".chat-order[open]"), card => card.dataset.orderId));
      flow.innerHTML = markup;
      flow.querySelectorAll("details.chat-order").forEach(card => {
        card.open = opened.has(card.dataset.orderId);
        if (card.dataset.orderId === focusOrder) {
          card.querySelector(onAction && card.open ? ".chat-order-action" : "summary")?.focus({preventScroll:true});
        }
      });
      if (nativeKey) document.getElementById(nativeKey)?.querySelector("a.link")?.focus({preventScroll:true});
      renderedHistory = markup;
      icons(flow);
    }
    document.getElementById("composer").style.display = "block";
    document.getElementById("sendBtn").disabled = waiting || Boolean(pendingLabel);
    if (followLatest) {
      if (!scrollToNativeOrder()) {
        const lastMessage = flow.lastElementChild;
        if (lastMessage && turns.length) flow.scrollTop = lastMessage.offsetTop - 12;
      }
    } else {
      flow.scrollTop = scrollTop;
    }
    renderTickets();
    refreshTickets().catch(() => {});
    if (waiting || turns.some(turn => turn.active) || nativeOrdersUnavailable) {
      historyTimer = setTimeout(() => refreshHomeHistory(false), nativeOrdersUnavailable ? 10000 : waiting ? 2500 : 5000);
    }
  } catch (error) {
    if (version !== historyRequest || !homeMode) return;
    nativeOrdersUnavailable = true;
    renderTickets();
    historyTimer = setTimeout(() => refreshHomeHistory(false), 10000);
    if (!flow.querySelector(".msg")) flow.innerHTML = textMessage("bot", "加载会话失败", error.message);
    else toast(error.message);
  }
}

const STARTERS = [
  {id:"plan",icon:"list-checks",label:"拆解一个任务",draft:"帮我拆解这项任务：\n目标：\n已有材料：\n我希望拿到："},
  {id:"brief",icon:"file-text",label:"整理一份摘要",draft:"帮我整理下面的内容，给出要点和待办：\n"}
];

function welcomeMessage() {
  const name = ME.trim();
  const starters = STARTERS.map(starter => '<button type="button" data-starter="' + starter.id +
    '"><i data-lucide="' + starter.icon + '" aria-hidden="true"></i><span>' + starter.label +
    '</span><i data-lucide="arrow-right" class="starter-arrow" aria-hidden="true"></i></button>').join("");
  return '<section class="chat-welcome chat-empty" aria-labelledby="chatWelcomeTitle">' +
    '<span class="chat-welcome-icon" aria-hidden="true"><i data-lucide="bot"></i></span>' +
    '<h3 id="chatWelcomeTitle">今天想推进什么？</h3>' +
    '<p>' + (name ? esc(name) + '，你好。' : '你好。') + '直接发给数字领导，或者从一个示例开始。</p>' +
    '<div class="chat-starters">' + starters + '</div>' +
    '</section>';
}

function scrollToNativeOrder() {
  const id = location.hash.slice(1);
  if (!/^native-order-t[1-9][0-9]{0,15}$/.test(id)) return false;
  const node = document.getElementById(id);
  if (!node) return false;
  node.scrollIntoView({block:"nearest"});
  return true;
}
document.getElementById("sessList").addEventListener("click", e => {
  const target = e.target.closest("[data-native-order]");
  if (!target) return;
  e.preventDefault();
  history.replaceState(null, "", CTX + "/chat#" + target.dataset.nativeOrder);
  if (!homeMode) showHome();
  else scrollToNativeOrder();
});
function leaderTurn(turn) {
  if (turn.status === "undelivered" &&
      /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(turn.requestId || "")) {
    const retry = '<button class="btn mini" type="button" data-undelivered-retry="' +
      esc(turn.requestId) + '">按原编号重试</button>';
    return markdownMessage(turn.assistantMarkdown ?? turn.assistant, "数字领导", retry);
  }
  if (Array.isArray(turn.nativeWorkOrders) && turn.nativeWorkOrders.length) {
    const cards = turn.nativeWorkOrders.map(order => {
      const key = nativeOrderKey(order.id);
      return key ? '<div class="chat-order" id="' + key + '"><div class="chat-order-detail">' +
        '<p><strong>' + esc(order.title) + '</strong> ' + badge(order.status) + '</p>' +
        '<a class="link" href="' + CTX + '/task/list#' + key + '">查看工单</a></div></div>' : '';
    }).join("");
    return markdownMessage(turn.assistantMarkdown, "数字领导", cards);
  }
  if (!turn.workOrder) return markdownMessage(turn.assistantMarkdown ?? turn.assistant);
  const order = turn.workOrder;
  const id = order.id;
  if (!Number.isSafeInteger(id) || id < 1) return markdownMessage(turn.assistant);
  const status = order.status ? badge(order.status) : "";
  const card = '<details class="chat-order" data-order-id="' + id + '">' +
    '<summary><i data-lucide="clipboard-list" class="order-icon" aria-hidden="true"></i><span>工单 #' + id + '</span>' + status +
    '<i data-lucide="chevron-down" class="order-chevron" aria-hidden="true"></i></summary>' +
    '<div class="chat-order-detail"><p>' + esc(order.note || "") + '</p>' +
    '<button class="chat-order-action" type="button" data-chat-order="' + id + '">查看工单<i data-lucide="arrow-right" aria-hidden="true"></i></button></div></details>';
  return markdownMessage(turn.assistantMarkdown, "数字领导", card);
}

function markdownMessage(text, author = "数字领导", after = "") {
  if (!text && after) return msgHtml("bot", author, after);
  if (!window.marked || !window.DOMPurify) {
    return msgHtml("bot", author, '<div class="bubble chat-text">' + esc(text) + '</div>' + after);
  }
  // 回复由模型生成。渲染后仅允许 Markdown 所需标签，过滤链接协议和事件属性。
  const html = DOMPurify.sanitize(marked.parse(String(text || ""), {gfm: true, async: false}), {
    ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "del",
      "ul", "ol", "li", "blockquote", "pre", "code", "a", "table", "thead", "tbody", "tr", "th", "td"],
    ALLOWED_ATTR: ["href", "title", "start", "colspan", "rowspan"],
    ALLOW_DATA_ATTR: false
  });
  return msgHtml("bot", author, '<div class="bubble markdown-reply">' + html + '</div>' + after);
}

function textMessage(kind, meta, text) {
  return msgHtml(kind, meta, '<div class="bubble chat-text">' + esc(text) + '</div>');
}

function msgHtml(kind, meta, inner) {
  const av = kind === "worker" ? '<span class="avatar worker"><i data-lucide="briefcase"></i></span>'
           : kind === "me" ? '' : '<span class="avatar"><i data-lucide="bot"></i></span>';
  return '<div class="msg ' + kind + '">' + av + '<div class="body"><div class="meta">' + meta + '</div>' + inner + '</div></div>';
}

async function openTask(id) {
  const request = ++taskRequest;
  changeComposerScope(id);
  homeMode = false;
  syncAttachmentControls();
  document.getElementById("chatBack").hidden = false;
  clearTimeout(historyTimer);
  historyRequest++;
  currentId = id;
  currentTask = null;
  updateLeaderStatus();
  document.querySelectorAll(".sess-item").forEach(el => el.classList.toggle("on", Number(el.dataset.id) === id));
  const flow = document.getElementById("chatFlow");
  flow.innerHTML = '<div class="skel skel-bubble" style="width:46%"></div><div class="skel skel-bubble" style="width:62%"></div><div class="skel skel-bubble" style="width:38%"></div>';
  document.getElementById("composer").style.display = "none";
  let d;
  try {
    d = await api("/api/tasks/" + id);
  } catch (e) {
    if (request === taskRequest && currentId === id) {
      flow.innerHTML = '<div class="empty">' + esc(e.message) + '</div>';
      document.getElementById("leaderStatus").textContent = "任务读取失败";
    }
    return;
  }
  if (request !== taskRequest || currentId !== id) return;
  const t = d.task; currentTask = t;
  updateLeaderStatus();
  document.getElementById("headTitle").textContent = t.title;
  document.getElementById("headBadge").innerHTML = badge(t.status);
  const prog = document.getElementById("headProg");
  prog.style.display = "block";
  const detail = document.getElementById("headDetail");
  detail.style.display = "inline-flex"; detail.href = CTX + "/task/detail/" + id;

  const msgs = [];
  (d.steps || []).forEach(s => msgs.push({ time: s.stepTime, sortTime: s.stepTimeMillis, kind: s.content.indexOf("Router 派单") === 0 ? "dispatch" : "step", text: s.content, source: s.source }));
  (d.comments || []).forEach(c => msgs.push({ time: c.createTime, sortTime: c.createTimeMillis, kind: "comment", author: c.authorName, text: c.content }));
  // 展示只到分钟，排序按实际时刻（毫秒）；同刻或旧数据无毫秒时回退展示字符串，
  // 再同则保持拼入顺序（步骤在前），保证稳定（Issue #423）。
  msgs.sort((a, b) => {
    if (typeof a.sortTime === "number" && typeof b.sortTime === "number" && a.sortTime !== b.sortTime) return a.sortTime - b.sortTime;
    return a.time < b.time ? -1 : a.time > b.time ? 1 : 0;
  });

  let html = "";
  msgs.forEach(m => {
    if (m.kind === "dispatch") {
      html += msgHtml("bot", "数字领导 · " + esc(m.time),
        '<div class="bubble" style="padding:0;background:transparent;border:none;box-shadow:none"><div class="dispatch-card">' +
        '<div class="dc-t"><i data-lucide="send"></i>派单确认</div><p>' + esc(m.text) + '</p>' +
        '<div class="dc-m"><span class="tag t-doing">' + esc(t.assigneeName || "待派单") + '</span><span id="dcStatus">' + badge(t.status) + '</span></div></div></div>');
    } else if (m.kind === "step") {
      html += msgHtml("step", "数字领导 · 进度同步 · " + esc(m.time) + (m.source ? ' · <span class="tag src">来源：' + esc(m.source) + '</span>' : ""),
        '<div class="bubble chat-text">' + esc(m.text.replace(/^Codex 工单分析：/, "工单分析：")) + '</div>');
    } else if (m.author === ME) {
      html += msgHtml("me", esc(m.time), '<div class="bubble chat-text">' + esc(m.text) + '</div>');
    } else if (m.author === t.assigneeName) {
      html += msgHtml("worker", esc(m.author) + " · " + esc(m.time), '<div class="bubble chat-text">' + esc(m.text) + '</div>');
    } else {
      html += msgHtml("bot", esc(m.author) + " · " + esc(m.time), '<div class="bubble chat-text">' + esc(m.text) + '</div>');
    }
  });
  if (t.deliverable && t.nativeStage) {
    html += markdownMessage(t.deliverable, "数字员工");
  } else if (t.deliverable) {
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
  if (t.status === "待派发") {
    html += msgHtml("bot", "数字领导",
      '<div class="bubble">任务尚未派发。 <button class="btn mini" type="button" onclick="retryDispatch(' + t.id + ')">重试派单</button></div>');
  }
  lastMsgCount = msgs.length;
  flow.innerHTML = html || '<div class="empty">暂无消息</div>';
  icons(flow);
  requestAnimationFrame(() => { document.getElementById("headProgFill").style.width = (STAGE[t.status] || 0) + "%"; });
  document.getElementById("composer").style.display = "block";
  flow.scrollTop = flow.scrollHeight;
}

// Keep one stable key per unchanged submission across transport failures.
const requestOwner=document.getElementById("bootMe").dataset.owner;
async function requestFor(kind,data) {
  if (!window.crypto?.subtle || !window.crypto?.randomUUID) throw new Error("派工需要 HTTPS 或本机安全访问地址");
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(data)));
  const digest=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  const slot="dep.request."+requestOwner+"."+kind;
  try {
    const old=JSON.parse(sessionStorage.getItem(slot)||"null");
    if(old?.digest===digest && old.key) return old.key;
    const key=crypto.randomUUID();
    sessionStorage.setItem(slot,JSON.stringify({digest,key}));
    return key;
  } catch(e) { throw new Error("无法保存请求标识，未提交；请启用会话存储后重试"); }
}
function clearRequest(kind) {
  try { sessionStorage.removeItem("dep.request."+requestOwner+"."+kind); } catch(e) { }
}
async function retryDispatch(id) {
  if (dispatchBusy) return;
  dispatchBusy = true;
  try {
    const result = await api("/api/tasks/" + id + "/dispatch", { method: "POST" });
    toast("数字领导已派单：" + (result.reason || ""));
    await loadSessions(id);
  } catch (e) {
    toast("派单未确认：" + e.message + "。请稍后重试派单。");
  } finally {
    dispatchBusy = false;
  }
}

async function retryUndelivered(requestId, button) {
  const turn = undeliveredTurns.get(requestId);
  if (!turn || pendingLabel || retryingUndelivered.has(requestId)) return;
  if (turn.attachmentName && !attachmentId.test(turn.attachmentId || "")) {
    toast("原附件引用暂不可用，未重新发送。");
    return;
  }
  retryingUndelivered.add(requestId);
  if (button) button.disabled = true;
  try {
    await api("/api/chat/leader", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({text:turn.user,
        ...(turn.attachmentId ? {attachmentId:turn.attachmentId} : {}), requestId})
    });
    toast("原消息已重新送达执行队列。");
  } catch (error) {
    toast(error.message || "原消息仍未送达，请稍后重试。");
  } finally {
    retryingUndelivered.delete(requestId);
    if (button) button.disabled = false;
    if (homeMode) refreshHomeHistory(false);
  }
}

function appendBubble(html) {
  const flow = document.getElementById("chatFlow");
  flow.insertAdjacentHTML("beforeend", html);
  icons(flow);
  flow.scrollTop = flow.scrollHeight;
  return flow.lastElementChild;
}
function waitingMessage() {
  return msgHtml("bot", "数字领导", '<div class="bubble" role="status" aria-label="正在回复"><span class="typing"><i></i><i></i><i></i></span></div>');
}
function leaderMessageText(text, name) {
  return name ? text + "\n附件：" + name : text;
}
async function sendComment() {
  const draft = composerInput.value;
  const text = draft.trim();
  if (!text) {
    // A selected attachment alone is not sendable; say so instead of
    // silently ignoring the click, and keep the attachment selected.
    if (homeMode && selectedAttachment && !pendingLabel) {
      toast("已选附件，还需输入一句文字再发送，附件会保留。");
      composerInput.focus();
    }
    return;
  }
  if (homeMode) {
    const send = document.getElementById("sendBtn");
    if (pendingLabel || send.disabled) return;
    const attachment = selectedAttachment;
    const payload = {text, ...(attachment ? {attachmentId:attachment.id} : {})};
    pendingLabel = "正在发送消息";
    updateLeaderStatus();
    send.disabled = true;
    attachmentRemove.disabled = true;
    composerInput.value = "";
    renderedHistory = null;
    document.querySelector(".chat-empty")?.remove();
    const optimistic = [appendBubble(textMessage("me", "我", leaderMessageText(text, attachment?.name))),
      appendBubble(waitingMessage())];
    try {
      const requestId = await requestFor("home",payload);
      await api("/api/chat/leader", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({...payload,requestId})
      });
      clearRequest("home");
      selectChatAttachment(null);
    } catch (error) {
      optimistic.forEach(bubble => bubble?.remove());
      toast(error.message);
      restoreComposerDraft("home", draft);
    } finally {
      pendingLabel = "";
      send.disabled = false;
      attachmentRemove.disabled = false;
      updateLeaderStatus();
      if (homeMode) refreshHomeHistory(true);
    }
    return;
  }
  if (!currentId || submittingComments.has(currentId)) return;
  if (currentTask?.nativeStage && !confirm("这条消息仅保存为平台协作留言，不会发送给 Vika Worker。继续？")) return;
  const taskId = currentId;
  const slot = "comment." + taskId;
  submittingComments.add(taskId);
  composerInput.value = "";
  const bubble = appendBubble(msgHtml("me", "我 · 刚刚", '<div class="bubble">' + esc(text) + "</div>"));
  try {
    const requestId = await requestFor(slot, { text });
    await api("/api/tasks/" + taskId + "/comments", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text, requestId }) });
    clearRequest(slot);
    if (currentId === taskId) openTask(taskId);
  } catch (e) {
    bubble?.remove();
    restoreComposerDraft(taskId, draft);
    toast(e.message || "发送失败");
  } finally {
    submittingComments.delete(taskId);
  }
}
/* 打开任务时每 30 秒静默同步：仅状态变化时原地更新徽章与进度，消息数变化才重渲染消息流（不整页重载） */
setInterval(async () => {
  if (pendingLabel || pollBusy) return;
  pollBusy = true;
  try {
    await refreshTickets();
    if (homeMode || !currentId || !currentTask) return;
    const id = currentId;
    const request = ++taskRequest;
    const d = await api("/api/tasks/" + id);
    if (request !== taskRequest || currentId !== id || !currentTask) return;
    const count = (d.steps || []).length + (d.comments || []).length;
    if (count !== lastMsgCount) { openTask(currentId); return; }
    if (d.task.status !== currentTask.status) {
      currentTask = d.task;
      updateLeaderStatus();
      document.getElementById("headBadge").innerHTML = badge(d.task.status);
      const dc = document.getElementById("dcStatus");
      if (dc) dc.innerHTML = badge(d.task.status);
      requestAnimationFrame(() => { document.getElementById("headProgFill").style.width = (STAGE[d.task.status] || 0) + "%"; });
    }
  } catch (e) { /* 静默同步失败不打扰用户 */ }
  finally { pollBusy = false; }
}, 30000);
document.getElementById("sendBtn").addEventListener("click", sendComment);
composerInput.addEventListener("keydown", e => {
  // Some browsers signal the last IME key with 229 after compositionend.
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  sendComment();
});
loadSessions().catch(e => {
  document.getElementById("sessList").innerHTML = '<div class="empty">' + esc(e.message) + '</div>';
  document.getElementById("leaderStatus").textContent = "工单读取失败";
});
</script>
</body>
</html>
