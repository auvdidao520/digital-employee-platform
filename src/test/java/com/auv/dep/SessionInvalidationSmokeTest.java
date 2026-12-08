package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.interceptor.LoginInterceptor;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * 会话失效冒烟（Issue #48）：真实 Spring + MyBatis + SQLite 链路验证——
 * 1. 正常登录的会话可通过 LoginInterceptor 复查；
 * 2. 账号被运营停用后，同一既有会话下一次请求被拒、会话被销毁并跳登录页；
 * 3. 密码被运营重置后，旧会话同样失效；重新登录的新会话恢复可用；
 * 4. 无版本快照的老会话被强制下线；
 * 5. spring-mvc.xml 中 LoginInterceptor 的 sysUserMapper 接线真实存在（子上下文加载校验）。
 */
public class SessionInvalidationSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    /** 有状态的会话桩：HashMap 属性 + invalidate 标记 */
    private static final class FakeSession {
        final Map<String, Object> attrs = new HashMap<>();
        final AtomicBoolean invalidated = new AtomicBoolean(false);
        final HttpSession proxy;

        FakeSession(SysUser loginUser, Integer versionSnapshot) {
            attrs.put("loginUser", loginUser);
            if (versionSnapshot != null) {
                attrs.put(LoginInterceptor.PWD_VERSION_ATTR, versionSnapshot);
            }
            InvocationHandler h = (p, method, args) -> {
                switch (method.getName()) {
                    case "getAttribute":
                        return attrs.get(args[0]);
                    case "setAttribute":
                        attrs.put((String) args[0], args[1]);
                        return null;
                    case "invalidate":
                        invalidated.set(true);
                        attrs.clear();
                        return null;
                    default:
                        return defaultValue(method.getReturnType());
                }
            };
            proxy = (HttpSession) Proxy.newProxyInstance(getClass().getClassLoader(),
                    new Class<?>[]{HttpSession.class}, h);
        }
    }

    private boolean preHandle(FakeSession session, AtomicReference<String> redirect) throws Exception {
        InvocationHandler reqH = (p, method, args) -> {
            switch (method.getName()) {
                case "getSession":
                    return session.proxy;
                case "getContextPath":
                    return "";
                default:
                    return defaultValue(method.getReturnType());
            }
        };
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpServletRequest.class}, reqH);
        InvocationHandler resH = (p, method, args) -> {
            if ("sendRedirect".equals(method.getName())) {
                redirect.set((String) args[0]);
            }
            return defaultValue(method.getReturnType());
        };
        HttpServletResponse response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpServletResponse.class}, resH);
        LoginInterceptor interceptor = new LoginInterceptor();
        interceptor.setSysUserMapper(ctx.getBean(com.auv.dep.mapper.SysUserMapper.class));
        return interceptor.preHandle(request, response, null);
    }

    private SysUser login(String username) {
        SysUser u = ctx.getBean(UserService.class).login(username, "123456");
        assertNotNull("登录应成功：" + username, u);
        return u;
    }

    private FakeSession sessionOf(SysUser loginUser) {
        return new FakeSession(loginUser,
                loginUser.getPwdVersion() == null ? 0 : loginUser.getPwdVersion());
    }

    @Test
    public void disabledAccountSessionRejected() throws Exception {
        SysUser viewer = login("viewer");
        FakeSession session = sessionOf(viewer);
        AtomicReference<String> redirect = new AtomicReference<>();
        assertTrue("正常会话应放行", preHandle(session, redirect));

        Integer viewerId = viewer.getId();
        assertTrue(ctx.getBean(OpsService.class).setAccountStatus(viewerId, false, "opsadmin"));
        assertFalse("停用后既有会话应被拒", preHandle(session, redirect));
        assertTrue("会话应被销毁", session.invalidated.get());
        assertEquals("/login", redirect.get());

        // 重新启用并重新登录后，新会话恢复可用；旧会话快照版本已过期，不复活
        assertTrue(ctx.getBean(OpsService.class).setAccountStatus(viewerId, true, "opsadmin"));
        assertFalse("旧会话不应因重新启用而复活", preHandle(sessionOf(viewer), redirect));
        assertTrue("新登录会话应放行", preHandle(sessionOf(login("viewer")), redirect));
    }

    @Test
    public void resetPasswordInvalidatesSession() throws Exception {
        SysUser admin = login("admin");
        FakeSession session = sessionOf(admin);
        AtomicReference<String> redirect = new AtomicReference<>();
        assertTrue(preHandle(session, redirect));
        assertTrue(ctx.getBean(OpsService.class).resetPassword(admin.getId(), "opsadmin"));
        assertFalse("重置密码后旧会话应失效", preHandle(session, redirect));
        assertTrue(session.invalidated.get());
        // Issue #49 落地后口径演进：重置后重新登录的新会话在 #48 意义上有效（版本快照被接受、
        // 会话不销毁），但因 must_change_pwd=1 被强制改密门拦下，只放行改密页——不再是无条件放行
        FakeSession fresh = sessionOf(login("admin"));
        assertFalse("须改密的新会话应被改密门拦下", preHandle(fresh, redirect));
        assertFalse("新会话不应被销毁（与旧会话失效相区别）", fresh.invalidated.get());
        assertEquals("/change-password", redirect.get());
    }

    @Test
    public void sessionWithoutSnapshotRejected() throws Exception {
        SysUser viewer = login("viewer");
        FakeSession legacy = new FakeSession(viewer, null);
        assertFalse("无版本快照的老会话应被强制下线",
                preHandle(legacy, new AtomicReference<>()));
        assertTrue(legacy.invalidated.get());
    }

    @Test
    public void interceptorWiringInSpringMvcXml() throws Exception {
        ClassPathXmlApplicationContext child = new ClassPathXmlApplicationContext();
        child.setParent(ctx);
        child.setConfigLocation("spring-mvc.xml");
        child.refresh();
        try {
            LoginInterceptor found = null;
            org.springframework.web.servlet.handler.AbstractHandlerMapping mapping =
                    child.getBean(org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping.class);
            // AbstractHandlerMapping 的拦截器列表无公开 getter，反射读 adaptedInterceptors 字段核对接线
            java.lang.reflect.Field f = org.springframework.web.servlet.handler.AbstractHandlerMapping.class
                    .getDeclaredField("adaptedInterceptors");
            f.setAccessible(true);
            java.util.List<?> adaptedList = (java.util.List<?>) f.get(mapping);
            for (Object adapted : adaptedList) {
                if (adapted instanceof org.springframework.web.servlet.handler.MappedInterceptor) {
                    Object inner = ((org.springframework.web.servlet.handler.MappedInterceptor) adapted).getInterceptor();
                    if (inner instanceof LoginInterceptor) {
                        found = (LoginInterceptor) inner;
                    }
                }
            }
            assertNotNull("spring-mvc.xml 应注册 LoginInterceptor", found);
            assertNotNull("LoginInterceptor 应已注入 sysUserMapper", found.getSysUserMapper());
        } finally {
            child.close();
        }
    }

    private static Object defaultValue(Class<?> type) {
        if (!type.isPrimitive()) {
            return null;
        }
        if (type == boolean.class) {
            return false;
        }
        if (type == char.class) {
            return '\0';
        }
        return 0;
    }
}
