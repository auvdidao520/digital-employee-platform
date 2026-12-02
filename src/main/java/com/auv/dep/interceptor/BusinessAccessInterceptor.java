package com.auv.dep.interceptor;

import com.auv.dep.entity.SysUser;
import org.springframework.web.servlet.HandlerInterceptor;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;

/**
 * 业务面访问控制（Issue #63）：与 OpsInterceptor 互为镜像，在服务端统一实施路由隔离——
 * 平台运营管理员（OPS_ADMIN）只允许停留在运营面（/ops、/api/ops/**）与登录/退出，
 * 不得进入普通业务页面、不得调用业务读写接口（落实 #30「看量不看内容」边界）：
 * 业务 API 返回明确 403 JSON，业务页面重定向到运营总览。
 * 普通账号（OWNER）不受本拦截器影响；OWNER 访问运营面由 OpsInterceptor 拒绝。
 * 拦截范围在 spring-mvc.xml 声明为全部业务路径（排除运营面与登录/注册/退出/静态资源），
 * 新增业务路由自动纳入隔离，不依赖各 Controller 自行补校验。
 */
public class BusinessAccessInterceptor implements HandlerInterceptor {

    private com.auv.dep.service.VikaNativeWorkOrderService nativeWork;

    public void setNativeWork(com.auv.dep.service.VikaNativeWorkOrderService nativeWork) {
        this.nativeWork = nativeWork;
    }

    /** 角色判定与 OpsInterceptor 同口径 */
    public static boolean isOpsAdmin(Object loginUser) {
        return loginUser instanceof SysUser
                && SysUser.TYPE_OPS_ADMIN.equals(((SysUser) loginUser).getAccountType());
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler)
            throws Exception {
        HttpSession session = request.getSession(false);
        Object loginUser = session == null ? null : session.getAttribute("loginUser");
        if (!isOpsAdmin(loginUser)) {
            if (nativeWork == null || nativeWork.businessAccessAllowed(loginUser)) return true;
            // Temporary single-owner deployment fence, NOT per-space isolation.
            // Block all business routes, including indirect views and knowledge exports.
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"code\":403,\"msg\":\"当前部署仅允许指定演示账号访问业务数据\",\"data\":null}");
            return false;
        }
        String uri = request.getRequestURI();
        if (uri.contains("/api/")) {
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"code\":403,\"msg\":\"运营管理员不可访问业务接口\",\"data\":null}");
            return false;
        }
        response.sendRedirect(request.getContextPath() + "/ops");
        return false;
    }
}
