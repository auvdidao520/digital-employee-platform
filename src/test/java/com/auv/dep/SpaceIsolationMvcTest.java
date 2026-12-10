package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import org.hamcrest.CoreMatchers;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.mock.web.MockServletContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.XmlWebApplicationContext;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 个人空间隔离 MVC 集成测试（Issue #64 / PR #67 Review 第 3 条）：
 * 以真实 spring-mvc.xml 构建 Web 上下文，经 MockMvc 走完整路由与拦截器链，
 * 验证两个 OWNER 空间之间的反向读写隔离（不只调用 Service 层）：
 * 1. 列表与详情：B 看不到种子空间的任务/知识，跨空间按 ID 读与「不存在」同响应；
 * 2. 反向写：B 不能给种子空间任务加步骤/留言/派单，写入不落库；
 * 3. B 经真实路由建的任务/知识，种子空间反向不可见、不可读、不可写；
 * 4. 跨空间知识沉淀（from-task）被拒绝。
 */
public class SpaceIsolationMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static final String RUN = String.valueOf(System.currentTimeMillis() % 1000000);
    private static final Pattern ID_PATTERN = Pattern.compile("\"id\":(\\d+)");

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static SysUser seedOwner;   // admin，空间 1（种子数据归属）
    private static SysUser otherOwner;  // 新注册 OWNER，独立空空间

    @BeforeClass
    public static void startFresh() {
        rootCtx = SmokeTestContext.open(databaseDir.getRoot());
        UserService userService = rootCtx.getBean(UserService.class);
        seedOwner = userService.login("admin", "123456");
        assertNotNull("种子空间主人 admin 应能登录", seedOwner);
        String name = "mvciso" + RUN;
        userService.register(name, "pw123456", "MVC隔离空间");
        otherOwner = userService.login(name, "pw123456");
        assertNotNull("新注册 OWNER 应能登录", otherOwner);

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
        // 与真实登录契约一致（Issue #48 / PR #78）：登录时把 pwd_version 快照写入
        // session，LoginInterceptor 逐请求复查；无快照的老会话会被强制重登
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
                user.getPwdVersion() == null ? 0 : user.getPwdVersion());
        return session;
    }

    private static int extractId(String body) {
        Matcher m = ID_PATTERN.matcher(body);
        assertTrue("响应应包含新建对象 id：" + body, m.find());
        return Integer.parseInt(m.group(1));
    }

    @Test
    public void taskListAndDetailAreSpaceScoped() throws Exception {
        MockHttpSession seed = sessionOf(seedOwner);
        MockHttpSession other = sessionOf(otherOwner);
        // 种子空间能看到自己的种子任务 101
        mockMvc.perform(get("/api/tasks").session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"id\":101")));
        mockMvc.perform(get("/api/tasks/101").session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
        // B 的列表不含种子任务；按 ID 直读与「不存在」同响应（code=1）
        mockMvc.perform(get("/api/tasks").session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.not(CoreMatchers.containsString("\"id\":101"))));
        mockMvc.perform(get("/api/tasks/101").session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")))
                .andExpect(content().string(CoreMatchers.containsString("101")));
    }

    @Test
    public void crossSpaceTaskWritesAreRejectedAndNotPersisted() throws Exception {
        MockHttpSession seed = sessionOf(seedOwner);
        MockHttpSession other = sessionOf(otherOwner);
        String marker = "XSPACE-MARK-" + RUN;
        mockMvc.perform(post("/api/tasks/101/steps").session(other)
                        .contentType("application/json")
                        .content("{\"content\":\"" + marker + "\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(post("/api/tasks/101/comments").session(other)
                        .contentType("application/json")
                        .content("{\"content\":\"" + marker + "\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(post("/api/tasks/101/dispatch").session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        // 种子空间回看任务详情：跨空间写入没有落库
        mockMvc.perform(get("/api/tasks/101").session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.not(CoreMatchers.containsString(marker))));
    }

    @Test
    public void createdTaskIsInvisibleAndUnwritableFromOtherSpace() throws Exception {
        MockHttpSession seed = sessionOf(seedOwner);
        MockHttpSession other = sessionOf(otherOwner);
        MvcResult created = mockMvc.perform(post("/api/tasks").session(other)
                        .contentType("application/json")
                        .content("{\"title\":\"B-ONLY-TASK-" + RUN + "\",\"content\":\"仅 B 可见\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")))
                .andReturn();
        int taskId = extractId(created.getResponse().getContentAsString());
        // B 自己可读
        mockMvc.perform(get("/api/tasks/" + taskId).session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
        // 种子空间反向：读不到、写不进、列表不含
        mockMvc.perform(get("/api/tasks/" + taskId).session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(post("/api/tasks/" + taskId + "/steps").session(seed)
                        .contentType("application/json").content("{\"content\":\"种子空间越界步骤\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(get("/api/tasks").session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.not(
                        CoreMatchers.containsString("B-ONLY-TASK-" + RUN))));
    }

    @Test
    public void knowledgeIsSpaceScopedInBothDirections() throws Exception {
        MockHttpSession seed = sessionOf(seedOwner);
        MockHttpSession other = sessionOf(otherOwner);
        // B 读不到种子知识条目 1，列表不含种子标题
        mockMvc.perform(get("/api/knowledge/1").session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(get("/api/knowledge").session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.not(
                        CoreMatchers.containsString("Java"))));
        // B 不能把种子空间的已完成任务 103 沉淀进自己空间
        mockMvc.perform(post("/api/knowledge/from-task/103").session(other)
                        .contentType("application/json").content("{}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        // B 经真实路由建条目，种子空间反向不可读、搜索不到
        String marker = "B-KNOW-" + RUN;
        MvcResult created = mockMvc.perform(post("/api/knowledge").session(other)
                        .contentType("application/json")
                        .content("{\"title\":\"" + marker + "\",\"category\":\"复盘经验\",\"content\":\"仅 B 可见\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")))
                .andReturn();
        int entryId = extractId(created.getResponse().getContentAsString());
        mockMvc.perform(get("/api/knowledge/" + entryId).session(other))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
        mockMvc.perform(get("/api/knowledge/" + entryId).session(seed))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        mockMvc.perform(get("/api/knowledge").session(seed).param("keyword", marker))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.not(CoreMatchers.containsString(marker))));
    }
}
