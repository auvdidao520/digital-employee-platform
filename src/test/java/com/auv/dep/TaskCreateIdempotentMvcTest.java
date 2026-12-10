package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Issue #429 回归：工单已创建但发布回执丢失时，用同一提交编号顺序重试
 * 必须取回第一次的工单，不得再建一张；换编号（明确新建另一张）或不带
 * 编号（定时/内部调用的既有口径）仍各建一张，标题/内容相同也不去重。
 */
public class TaskCreateIdempotentMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static SysUser owner;
    private static SysUser otherOwner;

    @BeforeClass
    public static void startFresh() {
        rootCtx = SmokeTestContext.open(databaseDir.getRoot());
        UserService userService = rootCtx.getBean(UserService.class);
        owner = userService.login("admin", "123456");
        assertNotNull("种子空间主人 admin 应能登录", owner);
        String name = "idem429-" + System.nanoTime();
        userService.register(name, "pw123456", "幂等空间");
        otherOwner = userService.login(name, "pw123456");
        assertNotNull(otherOwner);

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
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
                user.getPwdVersion() == null ? 0 : user.getPwdVersion());
        return session;
    }

    private JsonNode create(SysUser user, String body) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/tasks").session(sessionOf(user))
                        .contentType("application/json").content(body))
                .andExpect(status().isOk())
                .andReturn();
        return new ObjectMapper().readTree(result.getResponse().getContentAsByteArray());
    }

    private int countByTitle(SysUser user, String title) throws Exception {
        MvcResult result = mockMvc.perform(get("/api/tasks").session(sessionOf(user)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode list = new ObjectMapper().readTree(result.getResponse().getContentAsByteArray())
                .path("data");
        int count = 0;
        for (JsonNode task : list) {
            if (title.equals(task.path("title").asText())) {
                count++;
            }
        }
        return count;
    }

    private static String body(String title, String requestId) {
        return "{\"title\":\"" + title + "\",\"content\":\"说明\",\"priority\":\"中\","
                + "\"requiredSkill\":\"代码审查\",\"deadline\":\"2026-12-11 09:30\""
                + (requestId == null ? "" : ",\"requestId\":\"" + requestId + "\"") + "}";
    }

    @Test
    public void retryWithSameRequestIdReturnsFirstTaskWithoutDuplicate() throws Exception {
        String requestId = "42900000-0000-4000-8000-000000000001";
        JsonNode first = create(owner, body("idem-429-retry", requestId));
        assertEquals("首次创建应成功: " + first, 0, first.path("code").asInt(-1));
        int firstId = first.path("data").path("id").asInt();
        assertTrue(firstId > 0);
        assertFalse("回执不得回显提交编号", first.path("data").has("requestId"));
        assertFalse("回执不得回显内部编号键", first.path("data").has("requestKey"));

        // 回执丢失后原样顺序重试：同一编号、同一表单
        JsonNode retry = create(owner, body("idem-429-retry", requestId));
        assertEquals("重试应成功取回原工单: " + retry, 0, retry.path("code").asInt(-1));
        assertEquals("重试必须返回第一次的工单号", firstId, retry.path("data").path("id").asInt());
        assertEquals("不得再建第二张", 1, countByTitle(owner, "idem-429-retry"));

        // 重放不得重复落「任务创建」留痕
        MvcResult detail = mockMvc.perform(get("/api/tasks/" + firstId).session(sessionOf(owner)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode steps = new ObjectMapper().readTree(detail.getResponse().getContentAsByteArray())
                .path("data").path("steps");
        int creationSteps = 0;
        for (JsonNode step : steps) {
            if (step.path("content").asText().contains("任务创建")) {
                creationSteps++;
            }
        }
        assertEquals("创建留痕只应有一条", 1, creationSteps);
    }

    @Test
    public void sameRequestIdWithDifferentContentIsRejected() throws Exception {
        String requestId = "42900000-0000-4000-8000-000000000002";
        JsonNode first = create(owner, body("idem-429-original", requestId));
        assertEquals(0, first.path("code").asInt(-1));

        JsonNode clash = create(owner, body("idem-429-changed", requestId));
        assertNotEquals("同编号不同内容不得静默建单或冒充原单: " + clash,
                0, clash.path("code").asInt(0));
        assertTrue(clash.path("msg").asText().contains("发布编号已用于其他内容"));
        assertEquals(0, countByTitle(owner, "idem-429-changed"));
    }

    @Test
    public void newRequestIdOrNoRequestIdStillCreatesAnotherIdenticalTask() throws Exception {
        JsonNode first = create(owner, body("idem-429-twice",
                "42900000-0000-4000-8000-000000000003"));
        JsonNode second = create(owner, body("idem-429-twice",
                "42900000-0000-4000-8000-000000000004"));
        assertEquals(0, first.path("code").asInt(-1));
        assertEquals(0, second.path("code").asInt(-1));
        assertNotEquals("明确新建另一张（换编号）即使内容相同也应建新单",
                first.path("data").path("id").asInt(), second.path("data").path("id").asInt());

        JsonNode bare1 = create(owner, body("idem-429-bare", null));
        JsonNode bare2 = create(owner, body("idem-429-bare", null));
        assertEquals(0, bare1.path("code").asInt(-1));
        assertEquals(0, bare2.path("code").asInt(-1));
        assertNotEquals("不带编号保持既有口径：每次建一张",
                bare1.path("data").path("id").asInt(), bare2.path("data").path("id").asInt());
    }

    @Test
    public void sameRequestIdInAnotherSpaceIsIndependent() throws Exception {
        String requestId = "42900000-0000-4000-8000-000000000005";
        JsonNode mine = create(owner, body("idem-429-space", requestId));
        JsonNode theirs = create(otherOwner, body("idem-429-space", requestId));
        assertEquals(0, mine.path("code").asInt(-1));
        assertEquals("他人空间同编号不得撞单或取回我的工单: " + theirs,
                0, theirs.path("code").asInt(-1));
        assertNotEquals(mine.path("data").path("id").asInt(),
                theirs.path("data").path("id").asInt());
    }

    @Test
    public void malformedRequestIdIsRejectedWithoutCreating() throws Exception {
        JsonNode rejected = create(owner, body("idem-429-bad", "not-a-uuid"));
        assertNotEquals("编号格式不正确应拒绝: " + rejected, 0, rejected.path("code").asInt(0));
        assertEquals(0, countByTitle(owner, "idem-429-bad"));
    }
}
