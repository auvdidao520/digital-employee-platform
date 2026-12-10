<%@ taglib prefix="dep" tagdir="/WEB-INF/tags" %>
<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录 · 数字员工协作与绩效平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body class="login-page">
<div class="login-wrap">
  <div class="brand">DIGITAL EMPLOYEE PLATFORM</div>
  <h1>数字员工任务协作<br>与绩效评估平台</h1>
  <form method="post" action="${ctx}/login">
    <div class="field"><label>账号</label><input name="username" required placeholder="请输入账号"></div>
    <div class="field"><label>密码</label><input name="password" type="password" required placeholder="请输入密码"></div>
    <c:if test="${not empty error}">
      <p style="color:var(--red);font-size:13px;margin-top:12px;text-align:center">${error}</p>
    </c:if>
    <c:if test="${not empty msg}">
      <p style="color:var(--blue);font-size:13px;margin-top:12px;text-align:center">${msg}</p>
    </c:if>
    <button class="btn block" type="submit"><i data-lucide="log-in"></i>登 录</button>
  </form>
  <p style="font-size:13px;margin-top:16px;text-align:center"><a class="link" href="${ctx}/register">注册新账号</a></p>
  
</div>
<footer class="login-appearance" data-theme-mount aria-label="页面外观"></footer>
</body>
</html>
