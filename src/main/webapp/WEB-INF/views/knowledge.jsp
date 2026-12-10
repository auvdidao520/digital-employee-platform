<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>知识库 · 数字员工平台</title>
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
    <a href="${ctx}/board/knowledge" class="active"><i data-lucide="library"></i>知识库</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效考核</a>
    
    
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/agent/list"><i data-lucide="bot"></i>智能体管理</a>
    
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar"><div><h2>知识库</h2></div>
  <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div></div>
  <div class="kb-toolbar" id="kbToolbar">
    <span id="kbChips" style="display:flex;gap:8px;flex-wrap:wrap"></span>
    <label class="kb-search"><i data-lucide="search"></i><input id="kbKeyword" placeholder="搜索标题或正文"></label>
  </div>
  <div id="kbGrid" class="kb-grid"></div>
  <div class="panel rv" id="kbDetail" style="display:none;margin-top:14px"></div>
  <div class="panel rv" style="margin-top:14px"><h3>新增条目</h3>
    <form class="emp-form" id="kbForm">
      <div class="field"><label>标题</label><input id="kTitle" required placeholder="条目标题"></div>
      <div class="field"><label>分类</label><select id="kCategory">
        <option>编码规范</option><option>常见 Bug 模式</option><option>接口约定</option><option>复盘经验</option></select></div>
      <div class="field" style="grid-column:1/-1"><label>正文</label><input id="kContent" placeholder="条目正文"></div>
      <div class="form-actions"><button class="btn" type="submit"><i data-lucide="check"></i>保存</button></div>
    </form>
  </div>
</main>
<script>
const CTX = "${ctx}";
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let curCategory = "", curKeyword = "";
// 转义边界：srcLine 是可信构建器（用户字段在内部逐个 esc），调用处禁止再整体 esc（CR #75-2）
function srcLine(e) {
  if (e.sourceType === "任务沉淀") return "任务沉淀" + (e.sourceEmployeeName ? " · " + esc(e.sourceEmployeeName) + (e.sourceEmployeeArchived ? "（已归档）" : "") : "") + (e.sourceTaskTitle ? " · 任务「" + esc(e.sourceTaskTitle) + "」" : "");
  if (e.sourceType === "Vika 回流") return "来源 Vika" + (e.sourceEmployeeName ? " · " + esc(e.sourceEmployeeName) + (e.sourceEmployeeArchived ? "（已归档）" : "") : "");
  return "手动新增";
}
function loadChips() {
  fetch(CTX + "/api/knowledge/categories").then(r => r.json()).then(res => {
    const cats = res.data || [];
    kbChips.innerHTML = ['<button class="kb-chip ' + (curCategory === "" ? "on" : "") + '" data-cat="">全部</button>']
      .concat(cats.map(c => '<button class="kb-chip ' + (curCategory === c ? "on" : "") + '" data-cat="' + esc(c) + '">' + esc(c) + "</button>")).join("");
    kbChips.querySelectorAll(".kb-chip").forEach(b => b.onclick = () => { curCategory = b.dataset.cat; loadChips(); load(); });
    icons(kbToolbar);
  });
}
function load() {
  kbGrid.innerHTML = Array.from({length: 3}).map(() =>
    '<div class="kb-card"><div class="sk sk-line" style="width:45%"></div><div class="sk sk-line" style="width:80%"></div><div class="sk sk-line" style="width:65%"></div></div>').join("");
  const q = new URLSearchParams();
  if (curCategory) q.set("category", curCategory);
  if (curKeyword) q.set("keyword", curKeyword);
  fetch(CTX + "/api/knowledge?" + q.toString()).then(r => r.json()).then(res => {
    const list = res.data || [];
    kbGrid.innerHTML = list.length ? list.map(e => `
      <div class="kb-card" onclick="showDetail(\${esc(e.id)})">
        <span class="tag t-doing">\${esc(e.category || "未分类")}</span>
        <h4>\${esc(e.title)}</h4><p>\${esc(e.content || "")}</p>
        <div class="kb-src">\${srcLine(e)} · 更新于 \${esc(e.updateTime || "")}</div>
      </div>`).join("") : '<div class="kb-card"><h4>暂无条目</h4><p>换个分类或关键词试试。</p></div>';
    icons(kbGrid); reveal(document);
  });
}
function showDetail(id) {
  fetch(CTX + "/api/knowledge/" + id).then(r => r.json()).then(res => {
    if (res.code !== 0) { alert(res.msg); return; }
    const e = res.data;
    kbDetail.innerHTML = "<h3>" + esc(e.title) + "</h3>"
      + '<div class="kb-src" style="margin:0 0 10px">' + esc(e.category || "") + " · " + srcLine(e) + " · 更新于 " + esc(e.updateTime || "") + "</div>"
      + '<div class="kb-detail-body">' + esc(e.content || "") + "</div>";
    kbDetail.style.display = "";
    kbDetail.scrollIntoView({ behavior: "smooth" });
  });
}
let kwTimer;
kbKeyword.oninput = () => { clearTimeout(kwTimer); kwTimer = setTimeout(() => { curKeyword = kbKeyword.value.trim(); load(); }, 250); };
kbForm.onsubmit = ev => {
  ev.preventDefault();
  fetch(CTX + "/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: kTitle.value, category: kCategory.value, content: kContent.value }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg || "保存失败"); return; }
      toast("知识条目已新增"); kbForm.reset(); loadChips(); load();
    });
};
loadChips(); load();
</script>
</body>
</html>
