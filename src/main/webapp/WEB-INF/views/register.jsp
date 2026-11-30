<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>注册 · 数字员工协作与绩效平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<div class="login-wrap">
  <div class="brand">DIGITAL EMPLOYEE PLATFORM</div>
  <h1>注册新账号</h1>
  <c:choose>
    <c:when test="${registrationOpen}">
      <form method="post" action="${ctx}/register">
        <div class="field"><label>账号</label><input name="username" required placeholder="请输入账号"></div>
        <div class="field"><label>密码</label><input name="password" type="password" required placeholder="请输入密码"></div>
        <div class="field"><label>姓名</label><input name="realName" placeholder="请输入姓名（可空）"></div>
        <c:if test="${not empty error}">
          <p style="color:var(--red);font-size:13px;margin-top:12px;text-align:center">${error}</p>
        </c:if>
        <button class="btn block" type="submit"><i data-lucide="user-plus"></i>注 册</button>
      </form>
    </c:when>
    <c:otherwise>
      <p style="color:var(--muted);font-size:14px;margin-top:16px;text-align:center">注册已关闭，请联系平台运营</p>
    </c:otherwise>
  </c:choose>
  <p style="font-size:13px;margin-top:16px;text-align:center"><a class="link" href="${ctx}/login">返回登录</a></p>
</div>
</body>
</html>
