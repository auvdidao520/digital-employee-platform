<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>系统设置 · 运营控制台</title>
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
    <a href="${ctx}/ops/accounts"><i data-lucide="users"></i>账号管理</a>
    <a href="${ctx}/ops/spaces"><i data-lucide="boxes"></i>空间管理</a>
    <a href="${ctx}/ops/monitor"><i data-lucide="activity"></i>运行监控</a>
    <a href="${ctx}/ops/audit"><i data-lucide="scroll-text"></i>审计日志</a>
    <a href="${ctx}/ops/settings" class="active"><i data-lucide="settings"></i>系统设置</a>
    <a href="${ctx}/logout"><i data-lucide="log-out"></i>退出登录</a>
  </nav>
</aside>
<main class="main">
  <div class="topbar">
    <div><h2>系统设置</h2></div>
    <div class="userchip">${fn:escapeXml(sessionScope.loginUser.role)} · ${fn:escapeXml(sessionScope.loginUser.realName)}</div>
  </div>
  <div class="panel rv">
    <table><tbody>
      <tr><td style="width:220px">开放注册</td>
        <td><span class="tag t-doing" id="regState">—</span></td>
        <td style="text-align:right"><button class="btn secondary" id="btnReg" disabled>切换</button></td></tr>
    </tbody></table>
  </div>
</main>
<script>
const CTX = "${ctx}";
// regOpen 为 null 表示当前状态尚未核实，此时禁止切换，避免按默认值盲切（Issue #290）
let regOpen = null;
let seq = 0;
function render() {
  regState.textContent = regOpen ? "开启" : "关闭";
  regState.className = "tag " + (regOpen ? "t-done" : "t-pending");
  btnReg.textContent = regOpen ? "关闭注册" : "开启注册";
  btnReg.disabled = false;
}
function load() {
  const mySeq = ++seq;
  btnReg.disabled = true;
  fetch(CTX + "/api/ops/settings").then(r => r.json()).then(res => {
    if (mySeq !== seq) return; // 晚到的旧读取不得覆盖已确认的操作结果
    if (!res.data || typeof res.data.registrationOpen !== "boolean") throw new Error("bad response");
    regOpen = res.data.registrationOpen; render(); reveal(document);
  }).catch(() => {
    if (mySeq !== seq) return;
    regOpen = null; // 读取失败即状态未核实，重试只能重读，不能按旧值翻转
    regState.textContent = "读取失败";
    regState.className = "tag t-wait";
    btnReg.textContent = "重试";
    btnReg.disabled = false;
    reveal(document);
  });
}
btnReg.onclick = () => {
  if (regOpen === null) { load(); return; }
  const mySeq = ++seq;
  btnReg.disabled = true;
  fetch(CTX + "/api/ops/settings/registration", { method: "POST",
    body: new URLSearchParams({ open: !regOpen }) }).then(r => r.json()).then(res => {
    if (mySeq !== seq) return;
    if (res && typeof res.code === "number" && res.code !== 0) {
      // 服务端明确拒绝，状态确实未改变
      render();
      toast(res.msg || "保存失败，注册状态未改变");
      return;
    }
    if (!res.data || typeof res.data.registrationOpen !== "boolean") throw new Error("bad response");
    regOpen = res.data.registrationOpen; render();
    toast(regOpen ? "开放注册已开启" : "开放注册已关闭");
  }).catch(() => {
    if (mySeq !== seq) return;
    // 回执不明确：服务端可能已保存，不能断言状态未改变；标记待核对并重读（Issue #343）
    regOpen = null;
    regState.textContent = "待核对";
    regState.className = "tag t-wait";
    btnReg.textContent = "核对中…";
    btnReg.disabled = true;
    toast("保存回执不明确，正在核对注册状态");
    load();
  });
};
load();
</script>
</body>
</html>
