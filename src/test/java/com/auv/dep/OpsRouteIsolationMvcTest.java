package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockServletContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.XmlWebApplicationContext;

import static org.junit.Assert.assertNotNull;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.redirectedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 运营管理员业务路由隔离集成测试（Issue #63）：
 * 以真实 spring-mvc.xml 构建 Web 上下文（父上下文为真实 spring.xml + 临时 SQLite），
 * 经 MockMvc 走完整 DispatcherServlet 路由与拦截器链验证双向隔离，而非单测拦截器判断——
 * 1. OPS_ADMIN 调业务读/写接口一律 403 JSON；进业务页面一律重定向到运营总览；
 * 2. OPS_ADMIN 仍可使用运营接口与运营页面，且可正常退出登录；
 * 3. OWNER 仍可使用业务接口与业务页面；访问运营面仍被拒绝（#30 既有行为不回归）；
 * 4. 未登录访问业务接口仍按既有行为跳转登录页。
 */
public class OpsRouteIsolationMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static SysUser owner;
    private static SysUser opsAdmin;

    @BeforeClass
    public static void startFresh() {
        rootCtx = SmokeTestContext.open(databaseDir.getRoot());
        UserService userService = rootCtx.getBean(UserService.class);
        owner = userService.login("admin", "123456");
        opsAdmin = userService.login("opsadmin", "123456");
        assertNotNull("种子空间主人 admin 应能登录", owner);
        assertNotNull("种子运营管理员 opsadmin 应能登录", opsAdmin);

        webCtx = new XmlWebApplicationContext();
        webCtx.setParent(rootCtx);
        webCtx.setServletContext(new MockServletContext());
        webCtx.setConfigLocation("classpath:spring-mvc.xml");
        webCtx.refresh();
        mockMvc = MockMvcBuilders.webAppContextSetup(webCtx).build();
    }

    @AfterClass
    public static void close() {
        if (webCtx != null) {
            webCtx.close();
        }
        if (rootCtx != null) {
            rootCtx.close();
        }
    }

    private static MockHttpSession sessionOf(SysUser user) {
        MockHttpSession session = new MockHttpSession();
        session.setAttribute("loginUser", user);
        // 与 LoginController 的登录落点保持一致：写入 pwd_version 快照（Issue #48），
        // 否则会话会被 LoginInterceptor 的按请求复查视为无快照老会话而强制下线
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
                user.getPwdVersion() == null ? 0 : user.getPwdVersion());
        return session;
    }

    @Test
    public void opsAdminCannotCallBusinessApis() throws Exception {
        MockHttpSession session = sessionOf(opsAdmin);
        // 业务读接口
        mockMvc.perform(get("/api/tasks").session(session))
                .andExpect(status().isForbidden())
                .andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":403")));
        mockMvc.perform(get("/api/knowledge").session(session))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/api/dashboard/summary").session(session))
                .andExpect(status().isForbidden());
        // 业务写接口
        mockMvc.perform(post("/api/tasks/101/steps").session(session)
                        .contentType("application/json").content("{\"content\":\"x\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/employees").session(session)
                        .contentType("application/json").content("{\"name\":\"x\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    public void opsAdminBusinessPagesRedirectToOps() throws Exception {
        MockHttpSession session = sessionOf(opsAdmin);
        mockMvc.perform(get("/chat").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/ops"));
        mockMvc.perform(get("/task/list").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/ops"));
        mockMvc.perform(get("/board/employees").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/ops"));
        mockMvc.perform(get("/performance").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/ops"));
    }

    @Test
    public void opsAdminCanUseOpsSurfaceAndLogout() throws Exception {
        MockHttpSession session = sessionOf(opsAdmin);
        mockMvc.perform(get("/api/ops/overview").session(session))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":0")));
        mockMvc.perform(get("/ops").session(session))
                .andExpect(status().isOk());
        mockMvc.perform(get("/ops/accounts").session(session))
                .andExpect(status().isOk());
        // 退出登录不被业务面隔离拦截
        mockMvc.perform(get("/logout").session(sessionOf(opsAdmin)))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/login"));
    }

    @Test
    public void ownerCanUseBusinessSurface() throws Exception {
        MockHttpSession session = sessionOf(owner);
        mockMvc.perform(get("/api/tasks").session(session))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.CoreMatchers.containsString("\"code\":0")));
        mockMvc.perform(get("/chat").session(session))
                .andExpect(status().isOk());
        mockMvc.perform(get("/board/knowledge").session(session))
                .andExpect(status().isOk());
    }

    @Test
    public void ownerStillRejectedFromOpsSurface() throws Exception {
        MockHttpSession session = sessionOf(owner);
        mockMvc.perform(get("/api/ops/overview").session(session))
                .andExpect(status().isForbidden());
        mockMvc.perform(get("/ops").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/chat"));
    }

    @Test
    public void anonymousStillRedirectedToLogin() throws Exception {
        mockMvc.perform(get("/api/tasks"))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/login"));
    }
}
