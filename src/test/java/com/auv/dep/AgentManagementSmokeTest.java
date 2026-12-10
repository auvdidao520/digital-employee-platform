package com.auv.dep;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.TaskService;
import com.auv.dep.vo.AgentConsoleVO;
import com.auv.dep.vo.AgentTestRunVO;
import com.auv.dep.vo.TaskDetailVO;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;


import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 智能体管理冒烟测试（Issue #24）：真实 Spring + MyBatis + SQLite 链路验证——
 * 1. 种子 5 名员工各有岗位相符配置，推导状态与任务计数正确；
 * 2. 手动指派生成配置快照（落库 + task_step 留痕），记忆开/关快照有可观察差异；
 * 3. 并发/每日上限真实拦截超限指派；停用智能体不能接单；
 * 4. 测试运行是平台内模拟：不新增任务、不落快照。
 *
 * 每个测试类使用独立临时数据库，关闭上下文后由 JUnit 清理。
 */
public class AgentManagementSmokeTest {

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

    private Task newTask(String title) {
        Task t = new Task();
        t.setTitle(title);
        t.setContent("冒烟测试任务：" + title);
        t.setPriority("中");
        return ctx.getBean(TaskService.class).create(t, 1);
    }

    private DigitalEmployee newEmployee(String name) {
        DigitalEmployee e = new DigitalEmployee();
        e.setName(name);
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("doubao-seed-1.6");
        return ctx.getBean(EmployeeService.class).create(1, e);
    }

    @Test
    public void seedAgentsHaveConfigsAndDerivedStatus() {
        AgentService agentService = ctx.getBean(AgentService.class);
        assertTrue("种子 5 名智能体应都在列表中", agentService.listAgents(1).size() >= 5);

        AgentConfig shencha = agentService.configOf(1, 1);
        assertTrue("代码审查配置应含静态分析工具", shencha.getTools().contains("静态分析"));
        AgentConfig wenan = agentService.configOf(1, 5);
        assertTrue("技术文档配置应含代码检索工具", wenan.getTools().contains("代码检索"));
        assertEquals(Integer.valueOf(4096), wenan.getMaxTokens());

        AgentConsoleVO console1 = agentService.console(1, 1);
        assertEquals("小惟有进行中任务 101，应为运行中", "运行中", console1.getEmployee().getAgentStatus());
        assertTrue("当前任务数应 >=1", console1.getEmployee().getActiveTaskCount() >= 1);
        boolean has101 = false, has104 = false;
        for (Task t : console1.getTasks()) {
            if (t.getId() == 101) has101 = true;
            if (t.getId() == 104) has104 = true;
        }
        assertTrue("控制台任务应含 101 与 104", has101 && has104);
        assertNotNull("绩效摘要应有最新记录", console1.getPerformance().getLatest());
        assertFalse("绩效趋势不应为空", console1.getPerformance().getTrend().isEmpty());

        AgentConsoleVO console3 = agentService.console(1, 3);
        assertEquals("小新只有已完成任务，应为空闲", "空闲", console3.getEmployee().getAgentStatus());
    }

    @Test
    public void manualAssignAppliesConfigSnapshot() {
        AgentService agentService = ctx.getBean(AgentService.class);
        TaskService taskService = ctx.getBean(TaskService.class);

        // 先把小新的配置改成「记忆关闭 + 自定义参数」，指派后快照应逐项一致
        AgentConfig custom = new AgentConfig();
        custom.setSystemPrompt("你是销售数字员工小新（冒烟定制版），跟进客户时先确认身份与需求。");
        custom.setTools("消息发送,文档生成");
        custom.setMemoryEnabled(false);
        custom.setTemperature(1.1);
        custom.setMaxTokens(3000);
        custom.setConcurrencyLimit(3);
        custom.setDailyTaskLimit(10);
        agentService.saveConfig(1, 3, custom);

        Task task = newTask("冒烟：手动指派小新");
        Task assigned = taskService.assign(1, task.getId(), 3);
        assertEquals("待接单", assigned.getStatus());
        assertEquals(Integer.valueOf(3), assigned.getAssigneeId());

        AgentTaskContext snap = agentService.contextOfTask(task.getId());
        assertNotNull("指派后应有配置快照落库", snap);
        assertEquals("手动指派", snap.getDispatchMode());
        assertEquals(Boolean.FALSE, snap.getMemoryEnabled());
        assertEquals(Double.valueOf(1.1), snap.getTemperature());
        assertEquals("消息发送,文档生成", snap.getTools());
        assertTrue("记忆关闭时快照应明确不带入历史", snap.getHistoryContext().contains("不带入"));

        TaskDetailVO detail = taskService.detail(1, task.getId());
        assertNotNull("任务详情 VO 应带快照", detail.getAgentContext());
        boolean stepFound = false;
        for (TaskStep s : detail.getSteps()) {
            if (s.getContent().contains("智能体配置快照（手动指派）") && s.getContent().contains("长期记忆：关闭")) {
                stepFound = true;
            }
        }
        assertTrue("task_step 应有配置快照留痕（记忆关闭）", stepFound);

        // 对照：阿播保持记忆开启，指派后快照应带入历史绩效
        Task task2 = newTask("冒烟：手动指派阿播");
        taskService.assign(1, task2.getId(), 2);
        AgentTaskContext snap2 = agentService.contextOfTask(task2.getId());
        assertEquals(Boolean.TRUE, snap2.getMemoryEnabled());
        assertTrue("记忆开启时快照应带入历史绩效，实际：" + snap2.getHistoryContext(),
                snap2.getHistoryContext().contains("历史绩效平均分"));
    }

    @Test
    public void capacityLimitsBlockAssignment() {
        AgentService agentService = ctx.getBean(AgentService.class);
        TaskService taskService = ctx.getBean(TaskService.class);

        // 并发上限=1：接一单后第二单被拦
        DigitalEmployee a = newEmployee("冒烟甲");
        AgentConfig ca = agentService.configOf(1, a.getId());
        ca.setConcurrencyLimit(1);
        ca.setDailyTaskLimit(10);
        agentService.saveConfig(1, a.getId(), ca);
        taskService.assign(1, newTask("冒烟：甲一单").getId(), a.getId());
        try {
            taskService.assign(1, newTask("冒烟：甲二单").getId(), a.getId());
            fail("并发已满应拦截指派");
        } catch (IllegalStateException e) {
            assertTrue("拦截原因应含并发上限，实际：" + e.getMessage(), e.getMessage().contains("并发上限"));
        }

        // 每日上限=1：今日接一单后第二单被拦
        DigitalEmployee b = newEmployee("冒烟乙");
        AgentConfig cb = agentService.configOf(1, b.getId());
        cb.setConcurrencyLimit(5);
        cb.setDailyTaskLimit(1);
        agentService.saveConfig(1, b.getId(), cb);
        taskService.assign(1, newTask("冒烟：乙一单").getId(), b.getId());
        try {
            taskService.assign(1, newTask("冒烟：乙二单").getId(), b.getId());
            fail("每日已满应拦截指派");
        } catch (IllegalStateException e) {
            assertTrue("拦截原因应含每日任务上限，实际：" + e.getMessage(), e.getMessage().contains("每日任务上限"));
        }
    }

    @Test
    public void disabledAgentCannotTakeTasks() {
        AgentService agentService = ctx.getBean(AgentService.class);
        EmployeeService employeeService = ctx.getBean(EmployeeService.class);
        TaskService taskService = ctx.getBean(TaskService.class);

        DigitalEmployee c = newEmployee("冒烟丙");
        assertTrue(agentService.setEnabled(1, c.getId(), false));
        assertEquals("已停用", employeeService.get(1, c.getId()).getAgentStatus());
        try {
            taskService.assign(1, newTask("冒烟：丙接单").getId(), c.getId());
            fail("已停用智能体应被拦截");
        } catch (IllegalStateException e) {
            assertTrue(e.getMessage().contains("已停用"));
        }
        assertTrue(agentService.setEnabled(1, c.getId(), true));
        assertFalse("重新启用后不应再是已停用", "已停用".equals(employeeService.get(1, c.getId()).getAgentStatus()));
    }

    @Test
    public void testRunIsSimulatedAndCreatesNothing() {
        AgentService agentService = ctx.getBean(AgentService.class);
        TaskService taskService = ctx.getBean(TaskService.class);
        int before = taskService.list(1, null, null).size();

        AgentTestRunVO run = agentService.testRun(1, 3, "帮我修复一下支付回调的重复入账问题");
        assertTrue("结果应自带模拟标记", run.isSimulated());
        assertTrue(run.getNotice().contains("平台内模拟"));
        assertTrue("产出应明示非真实模型回复", run.getOutput().contains("非真实模型回复"));
        assertTrue("应列出实际引用工具", run.getTools().contains("单元测试运行"));
        assertEquals("测试运行不应新增任务", before, taskService.list(1, null, null).size());
    }

    @Test
    public void explicitEmptyToolsPersistInsteadOfRestoringDefaults() {
        AgentService agentService = ctx.getBean(AgentService.class);
        DigitalEmployee e = newEmployee("冒烟：无工具智能体");

        // 显式取消全部工具（前端发送空串）应原样保存，不得恢复岗位默认（#285）
        AgentConfig none = new AgentConfig();
        none.setTools("");
        agentService.saveConfig(1, e.getId(), none);
        assertEquals("显式空工具应保存为空", "", agentService.configOf(1, e.getId()).getTools());

        // 未提供 tools（null）仍回落岗位默认
        AgentConfig omitted = new AgentConfig();
        agentService.saveConfig(1, e.getId(), omitted);
        assertFalse("未提供工具应回落岗位默认",
                agentService.configOf(1, e.getId()).getTools().isEmpty());
    }
}
