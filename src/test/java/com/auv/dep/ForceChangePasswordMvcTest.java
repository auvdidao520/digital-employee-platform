package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.hamcrest.CoreMatchers;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.FixMethodOrder;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runners.MethodSorters;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockServletContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.XmlWebApplicationContext;

import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.redirectedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 强制改密测试（Issue #49）：真实 spring-mvc.xml + MockMvc——
 * 运营重置种子账号 viewer 的密码后（must_change_pwd=1）：
 * 1. 该账号登录后访问业务页面被重定向到改密页，业务 API 返回 403 JSON；
 * 2. 改密页与改密接口本身放行；原密码错误被拒；
 * 3. 改密成功后标记清零、运营账号视图不再显示「须改密」，新密码可登录、旧密码失效；
 * 4. 改密递增 pwd_version（Issue #48）：改密前的旧会话快照下一次请求被强制下线。
 * 用例间有状态依赖（同一账号串行走完重置→拦截→改密→复验），按方法名排序执行。
 */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
public class ForceChangePasswordMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static UserService userService;
    private static SysUserMapper sysUserMapper;
    private static Integer viewerId;
    private static SysUser viewerAfterReset;
    private static int versionAfterReset;

    @BeforeClass
    public static void startFresh() {
        rootCtx = SmokeTestContext.open(databaseDir.getRoot());
        userService = rootCtx.getBean(UserService.class);
        sysUserMapper = rootCtx.getBean(SysUserMapper.class);
        OpsService opsService = rootCtx.getBean(OpsService.class);

        viewerId = sysUserMapper.findByUsername("viewer").getId();
        assertTrue("运营重置 viewer 密码应成功", opsService.resetPassword(viewerId, "opsadmin"));
        SysUser flagged = sysUserMapper.findById(viewerId);
        assertEquals("重置后须改密标记应置位", Integer.valueOf(1), flagged.getMustChangePwd());

        viewerAfterReset = userService.login("viewer", "123456");
        assertNotNull("重置后用默认口令应能登录（改密在登录后强制）", viewerAfterReset);
        versionAfterReset = viewerAfterReset.getPwdVersion() == null ? 0 : viewerAfterReset.getPwdVersion();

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

    private static MockHttpSession sessionOf(SysUser user, int pwdVersion) {
        MockHttpSession session = new MockHttpSession();
        session.setAttribute("loginUser", user);
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR, pwdVersion);
        return session;
    }

    @Test
    public void t1_flaggedUserBlockedFromBusiness() throws Exception {
        MockHttpSession session = sessionOf(viewerAfterReset, versionAfterReset);
        mockMvc.perform(get("/chat").session(session))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/change-password"));
        mockMvc.perform(get("/api/tasks").session(session))
                .andExpect(status().isForbidden())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":403")));
    }

    @Test
    public void t2_changePasswordSurfaceReachableAndWrongOldRejected() throws Exception {
        MockHttpSession session = sessionOf(viewerAfterReset, versionAfterReset);
        mockMvc.perform(get("/change-password").session(session))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/account/change-password").session(session)
                        .contentType("application/json")
                        .content("{\"oldPassword\":\"wrong-old\",\"newPassword\":\"newpass1\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        assertEquals("原密码错误后标记应仍置位", Integer.valueOf(1),
                sysUserMapper.findById(viewerId).getMustChangePwd());
    }

    @Test
    public void t3_changePasswordSucceedsAndClearsFlag() throws Exception {
        MockHttpSession session = sessionOf(viewerAfterReset, versionAfterReset);
        mockMvc.perform(post("/api/account/change-password").session(session)
                        .contentType("application/json")
                        .content("{\"oldPassword\":\"123456\",\"newPassword\":\"newpass1\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));

        assertEquals("改密后标记应清零", Integer.valueOf(0),
                sysUserMapper.findById(viewerId).getMustChangePwd());
        assertTrue("新口令必须以哈希保存", com.auv.dep.common.PasswordHasher.isHashed(
                sysUserMapper.findByUsername("viewer").getPassword()));
        assertNotNull("新密码应可登录", userService.login("viewer", "newpass1"));
        assertNull("旧密码应失效", userService.login("viewer", "123456"));

        // 运营账号视图不再显示「须改密」
        OpsService opsService = rootCtx.getBean(OpsService.class);
        List<Map<String, Object>> accounts = opsService.accounts("viewer", null);
        assertEquals(1, accounts.size());
        assertEquals(Boolean.FALSE, accounts.get(0).get("mustChangePwd"));
    }

    @Test
    public void t4_preChangeSessionSnapshotInvalidated() throws Exception {
        // 用改密前的用户对象与版本快照重建会话：pwd_version 已递增，应被拦截器强制下线（Issue #48）
        MockHttpSession stale = sessionOf(viewerAfterReset, versionAfterReset);
        mockMvc.perform(get("/chat").session(stale))
                .andExpect(status().is3xxRedirection())
                .andExpect(redirectedUrl("/login"));
        // 会话已被拦截器 invalidate（销毁后 MockHttpSession 再取属性会抛 IllegalStateException），
        // 上面的 /login 重定向即其外在证据，此处不再重复断言会话内部状态
    }

    @Test
    public void t6_staleCasAndOpsPasswordRoute() throws Exception {
        SysUser current = sysUserMapper.findByUsername("viewer");
        assertEquals(0, sysUserMapper.changePasswordCas(viewerId, current.getPassword(),
                versionAfterReset, com.auv.dep.common.PasswordHasher.hash("otherpass")));
        assertNotNull(userService.login("viewer", "newpass1"));
        SysUser ops = userService.login("opsadmin", "123456");
        assertNotNull(ops);
        MockHttpSession session = sessionOf(ops, ops.getPwdVersion() == null ? 0 : ops.getPwdVersion());
        mockMvc.perform(get("/change-password").session(session)).andExpect(status().isOk());
        mockMvc.perform(post("/api/account/change-password").session(session)
                .contentType("application/json")
                .content("{\"oldPassword\":\"123456\",\"newPassword\":\"ops-new-pass\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
        assertNotNull(userService.login("opsadmin", "ops-new-pass"));
    }

    @Test
    public void t5_newSessionEntersBusiness() throws Exception {
        SysUser relogin = userService.login("viewer", "newpass1");
        assertNotNull(relogin);
        MockHttpSession session = sessionOf(relogin,
                relogin.getPwdVersion() == null ? 0 : relogin.getPwdVersion());
        mockMvc.perform(get("/chat").session(session))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/tasks").session(session))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
    }
}
