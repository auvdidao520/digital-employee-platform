package com.auv.dep.interceptor;

import com.auv.dep.entity.SysUser;
import org.springframework.web.servlet.HandlerInterceptor;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;

/**
 * 运营面访问控制（Issue #30）：/ops 与 /api/ops/** 仅平台运营管理员（OPS_ADMIN）可达。
 * 普通账号访问接口返回 403 JSON（明确拒绝），访问页面重定向回会话首页；
 * 未登录的情形由 LoginInterceptor 先行处理（跳转登录页）。
 */
public class OpsInterceptor implements HandlerInterceptor {

    /** 角色判定抽成静态方法便于冒烟测试直接断言 */
    public static boolean isOpsAdmin(Object loginUser) {
        return loginUser instanceof SysUser
                && SysUser.TYPE_OPS_ADMIN.equals(((SysUser) loginUser).getAccountType());
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler)
            throws Exception {
        HttpSession session = request.getSession(false);
        Object loginUser = session == null ? null : session.getAttribute("loginUser");
        if (isOpsAdmin(loginUser)) {
            return true;
        }
        String uri = request.getRequestURI();
        if (uri.contains("/api/ops/")) {
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"code\":403,\"msg\":\"无权访问运营接口\",\"data\":null}");
            return false;
        }
        response.sendRedirect(request.getContextPath() + (loginUser == null ? "/login" : "/chat"));
        return false;
    }
}
