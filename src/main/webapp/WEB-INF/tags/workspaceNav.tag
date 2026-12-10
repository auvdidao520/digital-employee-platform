<%@ tag pageEncoding="UTF-8" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<%@ attribute name="contextPath" required="true" type="java.lang.String" %>
<%@ attribute name="activePath" required="true" type="java.lang.String" %>
<%@ attribute name="variant" required="true" type="java.lang.String" %>
<nav class="app-navigation ${variant eq 'chat' ? 'sess-nav' : 'nav'}" aria-label="平台导航">
  <a href="${contextPath}/chat" class="${activePath eq '/chat' ? 'active' : ''}" aria-current="${activePath eq '/chat' ? 'page' : 'false'}"><i data-lucide="message-square" aria-hidden="true"></i>会话</a>
  <a href="${contextPath}/dashboard" class="${activePath eq '/dashboard' ? 'active' : ''}" aria-current="${activePath eq '/dashboard' ? 'page' : 'false'}"><i data-lucide="layout-dashboard" aria-hidden="true"></i>数据总览</a>
  <a href="${contextPath}/board/employees" class="${activePath eq '/board/employees' ? 'active' : ''}" aria-current="${activePath eq '/board/employees' ? 'page' : 'false'}"><i data-lucide="users" aria-hidden="true"></i>员工状态</a>
  <a href="${contextPath}/board/schedules" class="${activePath eq '/board/schedules' ? 'active' : ''}" aria-current="${activePath eq '/board/schedules' ? 'page' : 'false'}"><i data-lucide="alarm-clock" aria-hidden="true"></i>定时任务</a>
  <a href="${contextPath}/board/knowledge" class="${activePath eq '/board/knowledge' ? 'active' : ''}" aria-current="${activePath eq '/board/knowledge' ? 'page' : 'false'}"><i data-lucide="library" aria-hidden="true"></i>知识库</a>
  <a href="${contextPath}/performance" class="${activePath eq '/performance' ? 'active' : ''}" aria-current="${activePath eq '/performance' ? 'page' : 'false'}"><i data-lucide="trending-up" aria-hidden="true"></i>绩效考核</a>
  <a href="${contextPath}/task/list" class="${activePath eq '/task/list' ? 'active' : ''}" aria-current="${activePath eq '/task/list' ? 'page' : 'false'}"><i data-lucide="list-checks" aria-hidden="true"></i>任务协作</a>
  <a href="${contextPath}/agent/list" class="${activePath eq '/agent/list' ? 'active' : ''}" aria-current="${activePath eq '/agent/list' ? 'page' : 'false'}"><i data-lucide="bot" aria-hidden="true"></i>智能体管理</a>
  <a href="${contextPath}/rules" class="${activePath eq '/rules' ? 'active' : ''}" aria-current="${activePath eq '/rules' ? 'page' : 'false'}"><i data-lucide="sliders-horizontal" aria-hidden="true"></i>规则配置</a>
  <a href="${contextPath}/logout" class="${activePath eq '/logout' ? 'active' : ''}" aria-current="${activePath eq '/logout' ? 'page' : 'false'}"><i data-lucide="log-out" aria-hidden="true"></i>退出登录</a>
</nav>
<div class="workspace-settings" data-workspace-settings>
  <div class="workspace-account" title="${fn:escapeXml(sessionScope.loginUser.realName)} · ${fn:escapeXml(sessionScope.loginUser.role)}">
    <span class="workspace-account-icon" aria-hidden="true"><i data-lucide="user-round"></i></span>
    <span class="workspace-account-label">
      <strong>${fn:escapeXml(sessionScope.loginUser.realName)}</strong>
      <small>${fn:escapeXml(sessionScope.loginUser.role)}</small>
    </span>
  </div>
</div>
