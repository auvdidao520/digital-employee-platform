<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>账号管理 · 运营控制台</title>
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
    <a href="${ctx}/ops/accounts" class="active"><i data-lucide="users"></i>账号管理</a>
    <a href="${ctx}/ops/spaces"><i data-lucide="boxes"></i>空间管理</a>
    <a href="${ctx}/ops/monitor"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>账号管理</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <div class="panel rv">
    <div class="actions" style="display:flex;gap:10px;align-items:center;margin-bottom:14px">
      <input id="kw" placeholder="搜索账号或姓名" style="flex:1">
      <select id="st">
        <option value="">全部状态</option><option value="启用">启用</option><option value="停用">停用</option>
      </select>
      <button class="btn" id="btnSearch"><i data-lucide="search"></i>查询</button>
    </div>
    <table><thead><tr><th>账号</th><th>姓名</th><th>类型</th><th>状态</th><th>注册时间</th><th>最近活跃</th><th>操作</th></tr></thead>
    <tbody id="accBody"><tr><td colspan="7"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr></tbody></table>
  </div>
</main>
<script>
const CTX = "${ctx}";
const TYPE_TAG = { "OPS_ADMIN": "t-review", "OWNER": "t-doing" };
const TYPE_NAME = { "OPS_ADMIN": "平台管理员", "OWNER": "空间主人" };
// 只有最近一次查询能更新列表；旧响应晚到不得覆盖当前筛选结果与操作目标（Issue #291）
let loadSeq = 0;
function load() {
  const mySeq = ++loadSeq;
  accBody.innerHTML = '<tr><td colspan="7"><div class="skel skel-line"></div><div class="skel skel-line w80"></div></td></tr>';
  const q = new URLSearchParams({ keyword: kw.value.trim(), status: st.value });
  fetch(CTX + "/api/ops/accounts?" + q).then(r => r.json()).then(res => {
    if (mySeq !== loadSeq) return;
    if (!Array.isArray(res.data)) throw new Error("bad response");
    accBody.innerHTML = res.data.map(a =>
      `<tr><td>\${esc(a.username)}\${a.mustChangePwd ? ' <span class="tag t-wait">须改密</span>' : ""}</td><td>\${esc(a.realName ?? "—")}</td>` +
      `<td><span class="tag \${esc(TYPE_TAG[a.accountType] || "t-pending")}">\${esc(TYPE_NAME[a.accountType] || a.accountType)}</span></td>` +
      `<td><span class="tag \${esc(a.status === "启用" ? "t-done" : "t-pending")}">\${esc(a.status)}</span></td>` +
      `<td>\${esc(a.createTime ?? "—")}</td><td>\${esc(a.lastLoginTime ?? "—")}</td>` +
      `<td>\${a.accountType === "OPS_ADMIN" ? "—" :
        `<button class="tbtn" onclick="toggleStatus(\${esc(a.id)}, \${esc(a.status !== "启用")})"><i data-lucide="\${esc(a.status === "启用" ? "ban" : "check")}"></i>\${esc(a.status === "启用" ? "停用" : "启用")}</button>` +
        `<button class="tbtn" onclick="resetPwd(\${esc(a.id)})"><i data-lucide="key-round"></i>重置密码</button>`}</td></tr>`).join("")
      || '<tr><td colspan="7">没有符合条件的账号</td></tr>';
    icons(); reveal(document);
  }).catch(() => {
    if (mySeq !== loadSeq) return;
    accBody.innerHTML = '<tr><td colspan="7">账号列表读取失败 <button class="tbtn" onclick="load()">重试</button></td></tr>';
    reveal(document);
  });
}
function toggleStatus(id, enabled) {
  fetch(CTX + "/api/ops/accounts/" + id + "/status", { method: "POST",
    body: new URLSearchParams({ enabled }) }).then(r => r.json()).then(res => {
    toast(res.code === 0 ? (enabled ? "账号已启用" : "账号已停用") : res.msg); load();
  });
}
function resetPwd(id) {
  fetch(CTX + "/api/ops/accounts/" + id + "/reset-password", { method: "POST" })
    .then(r => r.json()).then(res => {
      toast(res.code === 0 ? "密码已重置为 123456，账号已标记须改密" : res.msg); load();
    });
}
btnSearch.onclick = load;
kw.addEventListener("keydown", e => { if (e.key === "Enter") load(); });
// 筛选一变，旧列表即不再代表当前条件：失效在途响应并撤下旧操作按钮
function filterChanged() {
  loadSeq++;
  accBody.innerHTML = '<tr><td colspan="7">筛选已变更，点击查询查看结果</td></tr>';
}
kw.addEventListener("input", filterChanged);
st.addEventListener("change", filterChanged);
load();
</script>
</body>
</html>
