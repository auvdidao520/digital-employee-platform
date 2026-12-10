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

import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Issue #419 回归：发布任务填截止时间不得被后端拒绝。
 *
 * 口径：页面按北京时间墙钟发送 "yyyy-MM-dd HH:mm"（Task.deadline 的
 * {@code @JsonFormat(timezone = "GMT+8")} 约定），存储为 UTC，列表/详情
 * 回显同一北京时间字符串；不随 JVM 部署时区漂移。留空仍可发布。
 * 页面侧（浏览器时区无关）由 task-list-regressions.test.cjs 覆盖。
 */
public class TaskDeadlineFormatMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static SysUser owner;
    private static TimeZone originalTimeZone;

    @BeforeClass
    public static void startFresh() {
        originalTimeZone = TimeZone.getDefault();
        rootCtx = SmokeTestContext.open(databaseDir.getRoot());
        owner = rootCtx.getBean(UserService.class).login("admin", "123456");
        assertNotNull("种子空间主人 admin 应能登录", owner);

        webCtx = new XmlWebApplicationContext();
        webCtx.setParent(rootCtx);
        webCtx.setServletContext(new MockServletContext());
        webCtx.setConfigLocation("classpath:spring-mvc.xml");
        webCtx.refresh();
        mockMvc = MockMvcBuilders.webAppContextSetup(webCtx).build();
    }

    @AfterClass
    public static void close() {
        TimeZone.setDefault(originalTimeZone);
        if (webCtx != null) {
            webCtx.close();
        }
        if (rootCtx != null) {
            rootCtx.close();
        }
    }

    private static MockHttpSession session() {
        MockHttpSession session = new MockHttpSession();
        session.setAttribute("loginUser", owner);
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
                owner.getPwdVersion() == null ? 0 : owner.getPwdVersion());
        return session;
    }

    private JsonNode create(String body) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/tasks").session(session())
                        .contentType("application/json").content(body))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode json = new ObjectMapper().readTree(result.getResponse().getContentAsByteArray());
        assertEquals("创建应成功: " + json, 0, json.path("code").asInt(-1));
        return json.path("data");
    }

    @Test
    public void beijingDeadlineCreatesAndEchoesInAnyJvmTimezone() throws Exception {
        for (String zone : new String[]{"Asia/Shanghai", "UTC", "America/New_York"}) {
            TimeZone.setDefault(TimeZone.getTimeZone(zone));
            JsonNode created = create("{\"title\":\"deadline-419-" + zone
                    + "\",\"priority\":\"中\",\"deadline\":\"2026-12-11 09:30\"}");
            assertEquals(zone + " 下创建回显截止时间漂移",
                    "2026-12-11 09:30", created.path("deadline").asText());
            int id = created.path("id").asInt();
            assertTrue(id > 0);

            MvcResult detail = mockMvc.perform(get("/api/tasks/" + id).session(session()))
                    .andExpect(status().isOk())
                    .andReturn();
            JsonNode detailJson = new ObjectMapper().readTree(detail.getResponse().getContentAsByteArray());
            assertEquals(zone + " 下详情回显截止时间漂移", "2026-12-11 09:30",
                    detailJson.path("data").path("task").path("deadline").asText());
        }
    }

    @Test
    public void emptyDeadlineStillCreates() throws Exception {
        JsonNode created = create("{\"title\":\"deadline-419-empty\",\"priority\":\"中\",\"deadline\":null}");
        assertTrue(created.path("deadline").isNull() || created.path("deadline").isMissingNode());
    }
}
