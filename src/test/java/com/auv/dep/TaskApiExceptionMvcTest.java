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
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.XmlWebApplicationContext;

import static org.junit.Assert.assertNotNull;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 任务接口统一异常响应测试（Issue #53）：真实 spring-mvc.xml + MockMvc，
 * 验证原先裸抛 500 的入口现在一律返回 code=1 的结构化 JSON：
 * 1. 对不存在的任务 id 调 dispatch/assign/status/sync-vika 均 code=1 且 HTTP 200（非 500 HTML）；
 * 2. 创建任务缺 title / 空 title 返回明确提示，合法 title 仍可创建；
 * 全局收口由 GlobalApiExceptionHandler 提供，本测试同时验证拦截器链（登录/运营隔离）不受影响——
 * OWNER 会话正常放行到业务接口才可能触发上述业务错误。
 */
public class TaskApiExceptionMvcTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static final int MISSING_ID = 999999;

    private static ClassPathXmlApplicationContext rootCtx;
    private static XmlWebApplicationContext webCtx;
    private static MockMvc mockMvc;
    private static SysUser owner;

    @BeforeClass
    public static void startFresh() {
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

    @Test
    public void missingTaskDispatchReturnsJsonFail() throws Exception {
        mockMvc.perform(post("/api/tasks/" + MISSING_ID + "/dispatch").session(session()))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")))
                // msg 为「任务不存在：999999」；Mock 响应默认编码非 UTF-8，只断言其中的 ASCII 数字部分
                .andExpect(content().string(CoreMatchers.containsString("999999")));
    }

    @Test
    public void missingTaskAssignReturnsJsonFail() throws Exception {
        mockMvc.perform(post("/api/tasks/" + MISSING_ID + "/assign").session(session())
                        .contentType("application/json").content("{\"employeeId\":1}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void missingTaskStatusReturnsJsonFail() throws Exception {
        mockMvc.perform(post("/api/tasks/" + MISSING_ID + "/status").session(session())
                        .contentType("application/json").content("{\"action\":\"start\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void missingTaskSyncVikaReturnsJsonFail() throws Exception {
        mockMvc.perform(post("/api/tasks/" + MISSING_ID + "/sync-vika").session(session()))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")))
                .andExpect(content().string(CoreMatchers.containsString("999999")));
    }

    @Test
    public void createWithoutTitleReturnsHint() throws Exception {
        mockMvc.perform(post("/api/tasks").session(session())
                        .contentType("application/json").content("{}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")))
                // msg 为「任务标题不能为空」，此处只断言 code（文案见 TaskController.create 校验）
                .andExpect(content().string(CoreMatchers.containsString("\"msg\":")));
        mockMvc.perform(post("/api/tasks").session(session())
                        .contentType("application/json").content("{\"title\":\"  \"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void malformedJsonReturnsStructuredBadRequest() throws Exception {
        mockMvc.perform(post("/api/tasks").session(session())
                .contentType("application/json").content("{malformed"))
                .andExpect(status().isBadRequest())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void invalidNumericParameterReturnsStructuredBadRequest() throws Exception {
        mockMvc.perform(post("/api/tasks/1/assign").session(session())
                .contentType("application/json").content("{\"employeeId\":\"not-an-id\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void assignToDisabledOrArchivedReturnsBusinessFailNot500() throws Exception {
        // 人工指派被停用/归档拦下是业务拒绝，应回 code=1 + 明确原因，不得走未知异常 500（#289）
        com.auv.dep.entity.DigitalEmployee e = new com.auv.dep.entity.DigitalEmployee();
        e.setName("冒烟：已停用智能体");
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("doubao-seed-1.6");
        e = rootCtx.getBean(com.auv.dep.service.EmployeeService.class).create(1, e);
        rootCtx.getBean(com.auv.dep.service.AgentService.class).setEnabled(1, e.getId(), false);

        com.auv.dep.entity.Task t = new com.auv.dep.entity.Task();
        t.setTitle("冒烟：指派给已停用智能体");
        t.setContent("验证业务拒绝不回系统错误");
        t.setPriority("中");
        t = rootCtx.getBean(com.auv.dep.service.TaskService.class).create(t, 1);

        mockMvc.perform(post("/api/tasks/" + t.getId() + "/assign").session(session())
                        .contentType("application/json")
                        .content("{\"employeeId\":" + e.getId() + "}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
        // 已归档员工同样应是业务拒绝而非 500（自备员工归档，不依赖种子状态）
        com.auv.dep.entity.DigitalEmployee archived = new com.auv.dep.entity.DigitalEmployee();
        archived.setName("冒烟：已归档智能体");
        archived.setRoleType("代码审查");
        archived.setSkills("代码审查");
        archived.setBaseModel("doubao-seed-1.6");
        com.auv.dep.service.EmployeeService employees =
                rootCtx.getBean(com.auv.dep.service.EmployeeService.class);
        archived = employees.create(1, archived);
        employees.delete(1, archived.getId());
        mockMvc.perform(post("/api/tasks/" + t.getId() + "/assign").session(session())
                        .contentType("application/json")
                        .content("{\"employeeId\":" + archived.getId() + "}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":1")));
    }

    @Test
    public void createWithTitleStillWorks() throws Exception {
        mockMvc.perform(post("/api/tasks").session(session())
                        .contentType("application/json")
                        .content("{\"title\":\"异常口径回归任务\",\"requiredSkill\":\"编码\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(CoreMatchers.containsString("\"code\":0")));
    }
}
