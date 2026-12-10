package com.auv.dep.interceptor;

import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.SysUserMapper;

import org.springframework.web.servlet.HandlerInterceptor;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;

/**
 * 登录拦截：session 中无 loginUser 时跳转登录页（/login 与静态资源已在 spring-mvc.xml 放行）。
 *
 * 会话时效复查（Issue #48）：仅凭 session 属性存在不足以证明账号仍有效——按请求以
 * loginUser.id 复查账号：账号不存在、已被停用、或 pwd_version 与登录时快照不一致
 * （期间发生过停用/启用/重置密码）时，立即销毁会话并跳登录页，使运营的停用与
 * 重置动作对既有会话立即止血。登录时由 LoginController 把 pwd_version 快照写入
 * session 的 {@link #PWD_VERSION_ATTR}；无快照的老会话一律视为失效，强制重登一次。
 *
 * 强制改密（Issue #49）：同一趟复查顺带读取 must_change_pwd——被运营重置过密码的账号
 * 在改密完成前只放行改密页/改密接口/退出登录，业务页面重定向改密页、业务 API 回 403 JSON。
 */
public class LoginInterceptor implements HandlerInterceptor {

    /** session 中保存登录时 pwd_version 快照的属性名 */
    public static final String PWD_VERSION_ATTR = "loginPwdVersion";

    // The internal handoff uses the freshly validated owner only, not the login snapshot.
    public static final String VERIFIED_OWNER_SUBJECT_ATTR = LoginInterceptor.class.getName() + ".verifiedOwnerSubject";

    private SysUserMapper sysUserMapper;

    public void setSysUserMapper(SysUserMapper sysUserMapper) {
        this.sysUserMapper = sysUserMapper;
    }

    // 供测试断言接线使用
    public SysUserMapper getSysUserMapper() {
        return sysUserMapper;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler)
            throws Exception {
        HttpSession session = request.getSession(false);
        Object loginUser = session == null ? null : session.getAttribute("loginUser");
        if (loginUser == null) {
            response.sendRedirect(request.getContextPath() + "/login");
            return false;
        }
        SysUser fresh = freshUser((SysUser) loginUser);
        if (!sessionStillValid(session, (SysUser) loginUser, fresh)) {
            session.invalidate();
            response.sendRedirect(request.getContextPath() + "/login");
            return false;
        }
        if (mustChangePassword(fresh) && !isChangePasswordPath(request)) {
            // 强制改密（Issue #49）：须改密账号在改密完成前不得进入任何业务面，
            // 只放行改密页、改密接口与退出登录；业务 API 返回明确 403 JSON
            String uri = request.getRequestURI() == null ? "" : request.getRequestURI();
            if (uri.contains("/api/")) {
                response.setStatus(HttpServletResponse.SC_FORBIDDEN);
                response.setContentType("application/json;charset=UTF-8");
                response.getWriter().write("{\"code\":403,\"msg\":\"当前密码为重置后的初始密码，请先修改密码\",\"data\":null}");
                return false;
            }
            response.sendRedirect(request.getContextPath() + "/change-password");
            return false;
        }
        if (SysUser.TYPE_OWNER.equals(fresh.getAccountType()) && SysUser.STATUS_ENABLED.equals(fresh.getStatus())) {
            request.setAttribute(VERIFIED_OWNER_SUBJECT_ATTR, fresh.getId());
        }
        return true;
    }

    private SysUser freshUser(SysUser loginUser) {
        if (sysUserMapper == null || loginUser.getId() == null) {
            return null;
        }
        return sysUserMapper.findById(loginUser.getId());
    }

    private boolean mustChangePassword(SysUser fresh) {
        return fresh != null && fresh.getMustChangePwd() != null && fresh.getMustChangePwd() == 1;
    }

    private boolean isChangePasswordPath(HttpServletRequest request) {
        String uri = request.getRequestURI() == null ? "" : request.getRequestURI();
        String ctx = request.getContextPath();
        if (ctx != null && !ctx.isEmpty() && uri.startsWith(ctx)) {
            uri = uri.substring(ctx.length());
        }
        return uri.equals("/change-password")
                || uri.equals("/api/account/change-password")
                || uri.equals("/logout");
    }

    private boolean sessionStillValid(HttpSession session, SysUser loginUser, SysUser fresh) {
        if (sysUserMapper == null || loginUser.getId() == null) {
            return false; // 未接线时失败关闭，不放行无法复查的会话
        }
        if (fresh == null || SysUser.STATUS_DISABLED.equals(fresh.getStatus())) {
            return false;
        }
        Object snapshot = session.getAttribute(PWD_VERSION_ATTR);
        int sessionVersion = snapshot instanceof Integer ? (Integer) snapshot : -1;
        int currentVersion = fresh.getPwdVersion() == null ? 0 : fresh.getPwdVersion();
        return sessionVersion == currentVersion;
    }
}
