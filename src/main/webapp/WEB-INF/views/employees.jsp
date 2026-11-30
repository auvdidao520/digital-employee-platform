<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>数字员工 · 数字员工平台</title>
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
    <a href="${ctx}/dashboard"><i data-lucide="layout-dashboard"></i>总览看板</a>
    <a href="${ctx}/task/list"><i data-lucide="list-checks"></i>任务协作</a>
    <a href="${ctx}/employee/list" class="active"><i data-lucide="users"></i>数字员工</a>
    <a href="${ctx}/performance"><i data-lucide="trending-up"></i>绩效看板</a>
    <a href="${ctx}/rules"><i data-lucide="sliders-horizontal"></i>规则配置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>数字员工档案</h2></div>
  <div class="userchip">${sessionScope.loginUser.role} · ${sessionScope.loginUser.realName}</div></div>
  <div class="panel rv"><h3 id="formTitle">新增员工</h3>
    <form class="emp-form" id="empForm">
      <input type="hidden" id="fId">
      <div class="field"><label>姓名</label><input id="fName" required></div>
      <div class="field"><label>岗位</label><select id="fRole">
        <option>客服</option><option>运营</option><option>销售</option><option>财务</option><option>研发</option><option>行政</option></select></div>
      <div class="field"><label>状态</label><select id="fStatus">
        <option>空闲</option><option>忙碌</option><option>停用</option></select></div>
      <div class="field"><label>技能（逗号分隔）</label><input id="fSkills" placeholder="客服话术,群答疑"></div>
      <div class="field"><label>基座模型</label><input id="fModel" value="doubao-seed-1.6"></div>
      <div class="field"><label>Vika 实例标识</label><input id="fVika" placeholder="如 vika-xiaoyan"></div>
      <div class="field"><label>&nbsp;</label><button class="btn" style="margin-top:0" type="submit"><i data-lucide="save"></i>保 存</button></div>
    </form>
  </div>
  <div class="panel rv"><table>
    <thead><tr><th>员工</th><th>岗位</th><th>技能</th><th>状态</th><th>Vika 绑定</th><th>累计完成</th><th>平均绩效</th><th>操作</th></tr></thead>
    <tbody id="empBody"></tbody></table></div>
</main>
<script>
const CTX = "${ctx}";
let employees = [];
function load() {
  fetch(CTX + "/api/employees").then(r => r.json()).then(res => {
    employees = res.data;
    empBody.innerHTML = employees.map(e =>
      `<tr><td><b>\${e.name}</b></td><td>\${e.roleType}</td><td>\${e.skills ?? ""}</td><td>\${e.status}</td>` +
      `<td>\${e.vikaInstance ? "已绑定：" + e.vikaInstance : "未绑定"}</td>` +
      `<td>\${e.totalTasks}</td><td><b style="color:var(--accent)">\${e.avgScore}</b></td>` +
      `<td><button class="mini" onclick="editEmp(\${e.id})"><i data-lucide="pencil"></i>编辑</button> ` +
      `<button class="mini danger" onclick="delEmp(\${e.id})"><i data-lucide="trash-2"></i>删除</button></td></tr>`).join("");
    reveal(document);
  });
}
function editEmp(id) {
  const e = employees.find(x => x.id === id);
  fId.value = e.id; fName.value = e.name; fRole.value = e.roleType; fStatus.value = e.status;
  fSkills.value = e.skills ?? ""; fModel.value = e.baseModel ?? ""; fVika.value = e.vikaInstance ?? "";
  formTitle.textContent = "编辑员工 · " + e.name;
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function delEmp(id) {
  if (!confirm("确认删除该员工档案？")) return;
  fetch(CTX + "/api/employees/" + id, { method: "DELETE" }).then(() => { toast("员工档案已删除"); load(); });
}
empForm.onsubmit = ev => {
  ev.preventDefault();
  const body = { name: fName.value, roleType: fRole.value, status: fStatus.value,
                 skills: fSkills.value, baseModel: fModel.value, vikaInstance: fVika.value };
  const id = fId.value;
  fetch(CTX + "/api/employees" + (id ? "/" + id : ""), {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }).then(() => { toast("员工档案已保存"); empForm.reset(); fId.value = ""; fModel.value = "doubao-seed-1.6"; formTitle.textContent = "新增员工"; load(); });
};
load();
</script>
</body>
</html>
