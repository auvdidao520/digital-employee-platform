package com.auv.dep;

import com.auv.dep.entity.OpsAuditLog;
import com.auv.dep.entity.SysUser;
import com.auv.dep.interceptor.OpsInterceptor;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * 运营控制台冒烟测试（Issue #30）：在真实 Spring + MyBatis + SQLite 链路上验证——
 * 1. 运营管理员 opsadmin 可登录且类型为 OPS_ADMIN，总览聚合数与种子一致；
 * 2. 运营接口字段白名单：总览/空间/账号只出元数据与聚合，绝不含空间内容与密码字段；
 * 3. 停用账号后无法登录、启用后恢复，且动作落审计日志；重置密码生效并标记须改密、落审计；
 * 4. 运营管理员账号不可停用；
 * 5. 账号搜索（关键词/状态）可用；
 * 6. 开放注册开关：关闭后注册被拒、开启后可注册，改设置落审计；
 * 7. 运行监控数据库自检连通；
 * 8. OpsInterceptor：普通账号访问运营接口被拒（403），管理员放行。
 *
 * 每个测试类使用独立临时数据库，关闭上下文后由 JUnit 清理。
 */
public class OpsAdminSmokeTest {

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

    private OpsService ops() {
        return ctx.getBean(OpsService.class);
    }

    private UserService users() {
        return ctx.getBean(UserService.class);
    }

    private Integer accountId(String username) {
        for (Map<String, Object> a : ops().accounts(null, null)) {
            if (username.equals(a.get("username"))) {
                return (Integer) a.get("id");
            }
        }
        return null;
    }

    private boolean auditHas(String action, String target) {
        for (OpsAuditLog log : ops().auditLogs()) {
            if (action.equals(log.getAction()) && target.equals(log.getTarget())
                    && "opsadmin".equals(log.getOperator())) {
                return true;
            }
        }
        return false;
    }

    @Test
    public void opsAdminLoginAndOverview() {
        SysUser ops = users().login("opsadmin", "123456");
        assertNotNull("种子运营管理员 opsadmin 应能登录", ops);
        assertEquals(SysUser.TYPE_OPS_ADMIN, ops.getAccountType());

        Map<String, Object> ov = ops().overview();
        assertTrue("注册用户至少为种子 3 个", (Integer) ov.get("userCount") >= 3);
        assertTrue("个人空间至少为种子 2 个", (Integer) ov.get("spaceCount") >= 2);
        assertEquals(5, ov.get("employeeCount"));
        assertEquals(6, ov.get("taskCount"));
        assertTrue("opsadmin 刚登录，今日活跃至少 1", (Integer) ov.get("dailyActive") >= 1);
        Set<String> allowed = new HashSet<>(Arrays.asList(
                "userCount", "spaceCount", "dailyActive", "employeeCount", "taskCount", "serverStatus", "taskTrend"));
        assertTrue("总览字段必须在白名单内，实际：" + ov.keySet(), allowed.containsAll(ov.keySet()));
    }

    @Test
    public void spacesAggregateOnly() {
        List<Map<String, Object>> spaces = ops().spaces();
        assertTrue("种子两个 OWNER 账号即两个空间（注册后更多）", spaces.size() >= 2);
        Map<String, Object> seed = spaces.get(0);
        assertEquals("admin", seed.get("ownerUsername"));
        assertEquals(5, seed.get("employeeCount"));
        assertEquals(6, seed.get("taskCount"));
        assertNotNull("种子空间最近活跃应有值", seed.get("lastActiveTime"));
        Set<String> allowed = new HashSet<>(Arrays.asList(
                "ownerId", "ownerUsername", "ownerName", "accountStatus", "employeeCount", "taskCount", "lastActiveTime"));
        for (Map<String, Object> s : spaces) {
            assertTrue("空间字段必须在白名单内，实际：" + s.keySet(), allowed.containsAll(s.keySet()));
        }
    }

    @Test
    public void accountsNoPasswordAndSearch() {
        List<Map<String, Object>> all = ops().accounts(null, null);
        assertTrue("账号至少为种子 3 个", all.size() >= 3);
        Set<String> allowed = new HashSet<>(Arrays.asList(
                "id", "username", "realName", "role", "accountType", "status",
                "mustChangePwd", "lastLoginTime", "createTime"));
        for (Map<String, Object> a : all) {
            assertTrue("账号字段必须在白名单内（无密码/内容），实际：" + a.keySet(),
                    allowed.containsAll(a.keySet()));
            assertFalse(a.containsKey("password"));
        }
        List<Map<String, Object>> found = ops().accounts("view", null);
        assertEquals("按账号关键词搜索应只命中 viewer", 1, found.size());
        assertEquals("viewer", found.get(0).get("username"));
        assertEquals("按姓名搜索应命中平台运营", 1, ops().accounts("平台运营", null).size());
    }

    @Test
    public void accountSearchTreatsLikeWildcardsLiterally() {
        // Issue #292：下划线/百分号是普通字符，不得当 LIKE 通配符匹配到别的账号
        assertNull(users().register("review_owner", "abc123", "下划线账号"));
        assertNull(users().register("reviewXowner", "abc123", "无下划线账号"));
        List<Map<String, Object>> found = ops().accounts("review_owner", null);
        assertEquals("查含下划线的完整账号应只命中它本身", 1, found.size());
        assertEquals("review_owner", found.get(0).get("username"));
        assertEquals("百分号按字面匹配，无账号含此字符应 0 命中", 0, ops().accounts("%", null).size());
        assertEquals("正常子串关键词仍可匹配两个账号", 2, ops().accounts("review", null).size());
    }

    @Test
    public void disableEnableWithAudit() {
        Integer viewerId = accountId("viewer");
        assertNotNull(viewerId);
        assertTrue(ops().setAccountStatus(viewerId, false, "opsadmin"));
        assertNull("被停用账号即使密码正确也不可登录", users().login("viewer", "123456"));
        assertTrue(users().isDisabled("viewer"));
        assertEquals("按停用状态筛选应命中 viewer", 1, ops().accounts(null, "停用").size());
        assertTrue("停用动作应落审计日志", auditHas("停用账号", "viewer"));

        assertTrue(ops().setAccountStatus(viewerId, true, "opsadmin"));
        assertNotNull("恢复启用后可登录", users().login("viewer", "123456"));
        assertTrue("启用动作应落审计日志", auditHas("启用账号", "viewer"));
    }

    @Test
    public void repeatedDisableAuditsAsNoChange() {
        // Issue #293：重试停用已停用账号，审计须区分实际变更与未变更
        assertNull(users().register("retrytarget", "abc123", "重试目标"));
        Integer id = accountId("retrytarget");
        assertNotNull(id);
        assertTrue(ops().setAccountStatus(id, false, "opsadmin"));
        assertTrue("同值重试仍应返回成功（账号确处于停用）", ops().setAccountStatus(id, false, "opsadmin"));
        int changed = 0;
        int unchanged = 0;
        for (OpsAuditLog log : ops().auditLogs()) {
            if ("停用账号".equals(log.getAction()) && "retrytarget".equals(log.getTarget())) {
                if (log.getResult() != null && log.getResult().contains("状态变更为「停用」")) {
                    changed++;
                } else if (log.getResult() != null && log.getResult().contains("未变更")) {
                    unchanged++;
                }
            }
        }
        assertEquals("实际变更只记一次", 1, changed);
        assertEquals("重试请求记为未变更", 1, unchanged);
        assertTrue("正常启用仍记实际变更", ops().setAccountStatus(id, true, "opsadmin"));
        assertNotNull(users().login("retrytarget", "abc123"));
    }

    @Test
    public void resetPasswordWithAuditAndFlag() {
        Integer viewerId = accountId("viewer");
        assertTrue(ops().resetPassword(viewerId, "opsadmin"));
        assertNotNull("重置后可用默认密码登录", users().login("viewer", "123456"));
        Map<String, Object> viewer = ops().accounts("viewer", null).get(0);
        assertEquals("重置后应标记须改密", Boolean.TRUE, viewer.get("mustChangePwd"));
        assertTrue("重置密码应落审计日志", auditHas("重置密码", "viewer"));
    }

    @Test
    public void opsAdminCannotBeDisabled() {
        Integer opsId = accountId("opsadmin");
        assertFalse("运营管理员账号不可停用", ops().setAccountStatus(opsId, false, "opsadmin"));
        assertNotNull(users().login("opsadmin", "123456"));
    }

    @Test
    public void registrationSwitch() {
        assertNull("默认开放注册应成功", users().register("newuser", "abc123", "新人"));
        assertNotNull("注册后可登录", users().login("newuser", "abc123"));
        assertNotNull("重复注册应被拒", users().register("newuser", "abc123", "新人"));

        ops().setRegistrationOpen(false, "opsadmin");
        String err = users().register("another", "abc123", "另一人");
        assertNotNull("注册关闭后应被拒", err);
        assertTrue("拒绝原因应说明注册已关闭，实际：" + err, err.contains("注册已关闭"));
        assertTrue("改设置应落审计日志", auditHas("修改系统设置", "开放注册开关"));

        ops().setRegistrationOpen(true, "opsadmin");
        assertNull("重新开启后可注册", users().register("another", "abc123", "另一人"));
    }

    @Test
    public void monitorHealth() {
        Map<String, Object> m = ops().monitor();
        assertEquals("运行中", m.get("serverStatus"));
        assertEquals("数据库自检应连通", "连通", m.get("dbStatus"));
        assertNotNull("定时任务执行记录列表不应为 null", m.get("jobRuns"));
    }

    @Test
    public void interceptorRejectsNonAdmin() throws Exception {
        SysUser normal = new SysUser();
        normal.setUsername("admin");
        normal.setAccountType(SysUser.TYPE_OWNER);
        AtomicInteger status = new AtomicInteger(-1);
        AtomicReference<String> redirect = new AtomicReference<>();
        assertFalse("普通账号访问运营接口应被拦截",
                preHandle(normal, "/api/ops/overview", status, redirect));
        assertEquals("应返回 403", 403, status.get());

        status.set(-1);
        assertFalse("普通账号访问运营页面应被拦截",
                preHandle(normal, "/ops/accounts", status, redirect));
        assertEquals("页面应重定向回会话首页", "/chat", redirect.get());

        SysUser opsAdmin = new SysUser();
        opsAdmin.setUsername("opsadmin");
        opsAdmin.setAccountType(SysUser.TYPE_OPS_ADMIN);
        assertTrue("运营管理员应放行", preHandle(opsAdmin, "/api/ops/overview", status, redirect));
        assertTrue(OpsInterceptor.isOpsAdmin(opsAdmin));
        assertFalse(OpsInterceptor.isOpsAdmin(normal));
        assertFalse(OpsInterceptor.isOpsAdmin(null));
    }

    /** 用动态代理拼最小的 request/session/response 桩，直接驱动拦截器断言行为 */
    private boolean preHandle(SysUser loginUser, String uri,
                              AtomicInteger status, AtomicReference<String> redirect) throws Exception {
        InvocationHandler sessionHandler = (proxy, method, args) -> {
            if ("getAttribute".equals(method.getName())) {
                return loginUser;
            }
            return defaultValue(method.getReturnType());
        };
        HttpSession session = (HttpSession) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpSession.class}, sessionHandler);
        InvocationHandler requestHandler = (proxy, method, args) -> {
            switch (method.getName()) {
                case "getSession":
                    return session;
                case "getRequestURI":
                    return "/dep" + uri;
                case "getContextPath":
                    return "";
                default:
                    return defaultValue(method.getReturnType());
            }
        };
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpServletRequest.class}, requestHandler);
        StringWriter body = new StringWriter();
        InvocationHandler responseHandler = (proxy, method, args) -> {
            switch (method.getName()) {
                case "setStatus":
                    status.set((Integer) args[0]);
                    return null;
                case "sendRedirect":
                    redirect.set((String) args[0]);
                    return null;
                case "getWriter":
                    return new PrintWriter(body);
                default:
                    return defaultValue(method.getReturnType());
            }
        };
        HttpServletResponse response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpServletResponse.class}, responseHandler);
        return new OpsInterceptor().preHandle(request, response, null);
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
