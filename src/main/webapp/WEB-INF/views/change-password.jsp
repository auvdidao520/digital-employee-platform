<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>修改密码 · 数字员工协作与绩效平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<script src="${ctx}/assets/vendor/lucide.min.js"></script>
<script src="${ctx}/assets/ui.js"></script>
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};</script>
</head>
<body>
<div class="login-wrap">
  <div class="brand">DIGITAL EMPLOYEE PLATFORM</div>
  <h1>修改密码</h1>
  <p style="font-size:13px;color:var(--muted);text-align:center;margin-bottom:16px">当前密码为重置后的初始密码，请先修改后再进入平台</p>
  <form id="changePwdForm">
    <div class="field"><label>原密码</label><input id="oldPassword" type="password" required placeholder="请输入原密码"></div>
    <div class="field"><label>新密码</label><input id="newPassword" type="password" required placeholder="至少 6 位，且不能与原密码相同"></div>
    <div class="field"><label>确认新密码</label><input id="confirmPassword" type="password" required placeholder="再次输入新密码"></div>
    <p id="changePwdError" style="display:none;color:var(--red);font-size:13px;margin-top:12px;text-align:center"></p>
    <button class="btn block" type="submit"><i data-lucide="key-round"></i>确认修改</button>
  </form>
  <p style="font-size:13px;margin-top:16px;text-align:center"><a class="link" href="${ctx}/logout">退出登录</a></p>
</div>
<script>
document.getElementById('changePwdForm').addEventListener('submit', function (e) {
  e.preventDefault();
  var oldPassword = document.getElementById('oldPassword').value;
  var newPassword = document.getElementById('newPassword').value;
  var confirmPassword = document.getElementById('confirmPassword').value;
  var errorEl = document.getElementById('changePwdError');
  function showError(msg) { errorEl.textContent = msg; errorEl.style.display = 'block'; }
  if (newPassword !== confirmPassword) { showError('两次输入的新密码不一致'); return; }
  fetch('${ctx}/api/account/change-password', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({oldPassword: oldPassword, newPassword: newPassword})
  }).then(function (r) { return r.json(); }).then(function (res) {
    if (res.code === 0) {
      // 服务端已注销本会话并递增密码版本，跳登录页用新密码重新登录
      window.location.href = '${ctx}/login';
    } else {
      showError(res.msg || '修改失败');
    }
  }).catch(function () { showError('请求失败，请稍后重试'); });
});
</script>
</body>
</html>
