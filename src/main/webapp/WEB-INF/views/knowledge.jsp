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
<title>知识库 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/board/knowledge" variant="workspace" />
</aside>
<main class="main">
  <div class="topbar"><div><h2>知识库</h2></div>
</div>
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
      <div class="form-actions"><button class="btn" type="submit" id="saveKnowledge"><i data-lucide="check"></i>保存</button></div>
    </form>
  </div>
</main>
<script>
const CTX = "${ctx}";
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let curCategory = "", curKeyword = "", categories = [];
let searchVersion = 0, detailVersion = 0, categoryVersion = 0, saving = false;
const saveKnowledge = document.getElementById("saveKnowledge");
async function knowledgeRequest(path, init) {
  const response = await fetch(CTX + path, {cache:"no-store", ...init});
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.code !== 0) throw Error(payload?.msg || "请求未确认，请稍后重试");
  return payload.data;
}
function clearDetail() {
  ++detailVersion;
  kbDetail.style.display = "none";
  kbDetail.textContent = "";
}
// 转义边界：srcLine 是可信构建器（用户字段在内部逐个 esc），调用处禁止再整体 esc（CR #75-2）
function srcLine(e) {
  if (e.sourceType === "任务沉淀") return "任务沉淀" + (e.sourceEmployeeName ? " · " + esc(e.sourceEmployeeName) + (e.sourceEmployeeArchived ? "（已归档）" : "") : "") + (e.sourceTaskTitle ? " · 任务「" + esc(e.sourceTaskTitle) + "」" : "");
  if (e.sourceType === "Vika 回流") return "来源 Vika" + (e.sourceEmployeeName ? " · " + esc(e.sourceEmployeeName) + (e.sourceEmployeeArchived ? "（已归档）" : "") : "");
  return "手动新增";
}
function renderChips() {
  kbChips.innerHTML = ['<button type="button" class="kb-chip ' + (curCategory === "" ? "on" : "") + '" data-cat="">全部</button>']
    .concat(categories.map(c => '<button type="button" class="kb-chip ' + (curCategory === c ? "on" : "") + '" data-cat="' + esc(c) + '">' + esc(c) + "</button>")).join("");
  kbChips.querySelectorAll(".kb-chip").forEach(b => b.onclick = () => {
    curCategory = b.dataset.cat;
    clearDetail();
    renderChips();
    load();
  });
  icons(kbToolbar);
}
async function loadChips() {
  const version = ++categoryVersion;
  try {
    const list = await knowledgeRequest("/api/knowledge/categories");
    if (!Array.isArray(list)) throw Error("分类数据格式无效");
    if (version !== categoryVersion) return;
    categories = list;
  } catch (error) {
    if (version !== categoryVersion) return;
    toast("分类暂不可读取：" + error.message);
  }
  renderChips();
}
async function load() {
  const version = ++searchVersion;
  kbGrid.innerHTML = Array.from({length: 3}).map(() =>
    '<div class="kb-card"><div class="sk sk-line" style="width:45%"></div><div class="sk sk-line" style="width:80%"></div><div class="sk sk-line" style="width:65%"></div></div>').join("");
  const q = new URLSearchParams();
  if (curCategory) q.set("category", curCategory);
  if (curKeyword) q.set("keyword", curKeyword);
  try {
    const list = await knowledgeRequest("/api/knowledge?" + q.toString());
    if (!Array.isArray(list)) throw Error("检索数据格式无效");
    if (version !== searchVersion) return;
    kbGrid.innerHTML = list.length ? list.map(e => `
      <div class="kb-card" onclick="showDetail(\${esc(e.id)})">
        <span class="tag t-doing">\${esc(e.category || "未分类")}</span>
        <h4>\${esc(e.title)}</h4><p>\${esc(e.content || "")}</p>
        <div class="kb-src">\${srcLine(e)} · 更新于 \${esc(e.updateTime || "")}</div>
      </div>`).join("") : '<div class="kb-card"><h4>暂无条目</h4><p>换个分类或关键词试试。</p></div>';
    icons(kbGrid); reveal(document);
  } catch (error) {
    if (version !== searchVersion) return;
    kbGrid.innerHTML = '<div class="kb-card" role="status"><h4>查询失败</h4><p>' + esc(error.message) + '</p></div>';
  }
}
async function showDetail(id) {
  const version = ++detailVersion;
  kbDetail.style.display = "";
  kbDetail.textContent = "正在读取条目…";
  try {
    const e = await knowledgeRequest("/api/knowledge/" + id);
    if (!e || typeof e.title !== "string") throw Error("条目数据格式无效");
    if (version !== detailVersion) return;
    kbDetail.innerHTML = "<h3>" + esc(e.title) + "</h3>"
      + '<div class="kb-src" style="margin:0 0 10px">' + esc(e.category || "") + " · " + srcLine(e) + " · 更新于 " + esc(e.updateTime || "") + "</div>"
      + '<div class="kb-detail-body">' + esc(e.content || "") + "</div>";
    kbDetail.style.display = "";
    kbDetail.scrollIntoView({behavior:"smooth"});
  } catch (error) {
    if (version === detailVersion) kbDetail.textContent = "读取条目失败：" + error.message;
  }
}
let kwTimer;
kbKeyword.oninput = () => {
  ++searchVersion;
  clearDetail();
  clearTimeout(kwTimer);
  curKeyword = kbKeyword.value.trim();
  kwTimer = setTimeout(load,250);
};
kbForm.onsubmit = async ev => {
  ev.preventDefault();
  if (saving) return;
  saving = true;
  saveKnowledge.disabled = true;
  const submitted = {title:kTitle.value, category:kCategory.value, content:kContent.value};
  try {
    const saved = await knowledgeRequest("/api/knowledge", {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify(submitted)});
    if (!Number.isSafeInteger(saved?.id) || saved.id < 1) throw Error("未能确认条目编号");
    toast("知识条目已新增");
    // 回执只清已提交的那一份；等待期间新写的草稿保留（同 #390/#327 模式）。
    if (kTitle.value === submitted.title && kCategory.value === submitted.category
        && kContent.value === submitted.content) kbForm.reset();
    loadChips();
    load();
  } catch (error) {
    toast("保存未确认，请先刷新列表再重试：" + error.message);
  } finally {
    saving = false;
    saveKnowledge.disabled = false;
  }
};
loadChips(); load();
</script>
</body>
</html>
