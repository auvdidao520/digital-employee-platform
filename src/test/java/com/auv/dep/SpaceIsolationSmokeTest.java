package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.DashboardService;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.KnowledgeService;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 个人空间隔离冒烟（Issue #64）：
 * 种子数据归属空间 1（admin）；每个用例注册一个全新 OWNER（= 一个全新空空间），断言：
 * - 新空间初始为空（员工/任务/知识库/定时任务/智能体/看板/排名）；
 * - 跨空间按 ID 读取返回不存在、写入被拒绝（员工/任务/知识库/定时任务/智能体配置/评分规则）；
 * - 跨空间指派（把他人空间的员工派给自己的任务、定时任务指派他人员工）被拒绝；
 * - 运营聚合 spaces() 按 space_id 真实归属逐空间计数，与各空间实时数据一致。
 */
public class SpaceIsolationSmokeTest {

    private static final int SEED_SPACE = 1; // admin，种子数据归属
    private static final AtomicInteger SEQ = new AtomicInteger();
    private static final String RUN = String.valueOf(System.currentTimeMillis() % 1000000);

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static UserService userService;
    private static EmployeeService employeeService;
    private static TaskService taskService;
    private static KnowledgeService knowledgeService;
    private static ScheduleService scheduleService;
    private static PerformanceService performanceService;
    private static DashboardService dashboardService;
    private static AgentService agentService;
    private static OpsService opsService;

    @BeforeClass
    public static void init() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        userService = ctx.getBean(UserService.class);
        employeeService = ctx.getBean(EmployeeService.class);
        taskService = ctx.getBean(TaskService.class);
        knowledgeService = ctx.getBean(KnowledgeService.class);
        scheduleService = ctx.getBean(ScheduleService.class);
        performanceService = ctx.getBean(PerformanceService.class);
        dashboardService = ctx.getBean(DashboardService.class);
        agentService = ctx.getBean(AgentService.class);
        opsService = ctx.getBean(OpsService.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    /** 注册一个全新 OWNER，返回其账号 id（即其个人空间标识） */
    private int newSpace() {
        String name = "iso" + RUN + "_" + SEQ.incrementAndGet();
        userService.register(name, "pw123456", "隔离测试空间");
        SysUser u = userService.login(name, "pw123456");
        assertNotNull(u);
        assertNotNull(u.getId());
        return u.getId();
    }

    private DigitalEmployee newEmployee(String name) {
        DigitalEmployee e = new DigitalEmployee();
        e.setName(name);
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("doubao-seed-1.6");
        return e;
    }

    private Task newTask(String title) {
        Task t = new Task();
        t.setTitle(title);
        t.setContent("隔离测试任务：" + title);
        t.setPriority("中");
        return t;
    }

    @Test
    public void newSpaceStartsEmpty() {
        int b = newSpace();
        assertTrue("新空间员工应为空", employeeService.list(b).isEmpty());
        assertTrue("新空间任务应为空", taskService.list(b, null, null).isEmpty());
        assertTrue("新空间知识库应为空", knowledgeService.list(b, null, null).isEmpty());
        assertTrue("新空间定时任务应为空", scheduleService.list(b).isEmpty());
        assertTrue("新空间智能体应为空", agentService.listAgents(b).isEmpty());
        assertTrue("新空间绩效排名应为空", performanceService.ranking(b).isEmpty());
        Map<String, Object> summary = dashboardService.summary(b);
        assertEquals(0, summary.get("employeeCount"));
        assertEquals(0, summary.get("taskCount"));
    }

    @Test
    public void crossSpaceEmployeeAccessBlocked() {
        int b = newSpace();
        // 种子员工 1 属空间 1：B 读不到、改不动、删不掉、配置读不到、启停无效
        assertNull(employeeService.get(b, 1));
        String seedName = employeeService.get(SEED_SPACE, 1).getName();
        DigitalEmployee upd = newEmployee("被篡改的名字");
        upd.setId(1);
        assertFalse(employeeService.update(b, upd));
        assertEquals(seedName, employeeService.get(SEED_SPACE, 1).getName());
        assertFalse(employeeService.delete(b, 1));
        assertNotNull(employeeService.get(SEED_SPACE, 1));
        assertNull(agentService.configOf(b, 1));
        assertNull(agentService.console(b, 1));
        assertFalse(agentService.setEnabled(b, 1, false));
        try {
            agentService.testRun(b, 1, "跨空间试运行");
            fail("跨空间试运行应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        // B 在自己空间建员工：归属被服务端强制为 B，不影响空间 1
        int seedCount = employeeService.list(SEED_SPACE).size();
        DigitalEmployee mine = employeeService.create(b, newEmployee("B的员工"));
        assertEquals(Integer.valueOf(b), mine.getSpaceId());
        assertEquals(seedCount, employeeService.list(SEED_SPACE).size());
        assertEquals(1, employeeService.list(b).size());
    }

    @Test
    public void crossSpaceTaskAccessBlocked() {
        int b = newSpace();
        // 种子任务 101（已完成）属空间 1：B 看不到详情、派不动、改不了状态、留不了痕
        assertNull(taskService.detail(b, 101));
        try {
            taskService.dispatch(b, 101);
            fail("跨空间派发应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        try {
            taskService.changeStatus(b, 101, "开始执行", null, null, null);
            fail("跨空间改状态应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        try {
            taskService.addStep(b, 101, "跨空间步骤");
            fail("跨空间加步骤应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        try {
            taskService.addComment(b, 101, "B", "跨空间留言", null);
            fail("跨空间留言应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        // B 建自己的任务后，不能把空间 1 的员工（id=1）指派过来
        Task mine = taskService.create(newTask("B空间任务"), b);
        assertEquals(Integer.valueOf(b), mine.getSpaceId());
        try {
            taskService.assign(b, mine.getId(), 1);
            fail("跨空间指派员工应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        assertTrue("B 的任务不应出现在空间 1 列表",
                taskService.list(SEED_SPACE, null, null).stream()
                        .noneMatch(t -> t.getId().equals(mine.getId())));
    }

    @Test
    public void taskCreationIgnoresClientAssignmentAndExecutionFields() {
        int b = newSpace();
        Task input = newTask("伪造归属及执行字段");
        input.setSpaceId(SEED_SPACE);
        input.setCreatorId(SEED_SPACE);
        input.setAssigneeId(1);
        input.setDeliverable("未执行的产出");
        input.setVikaSessionId("untrusted");
        Task saved = taskService.create(input, b);
        assertEquals(Integer.valueOf(b), saved.getSpaceId());
        assertEquals(Integer.valueOf(b), saved.getCreatorId());
        assertNull(saved.getAssigneeId());
        assertNull(saved.getDeliverable());
        assertNull(saved.getVikaSessionId());
        assertEquals("待派发", saved.getStatus());
        assertTrue(agentService.console(SEED_SPACE, 1).getTasks().stream()
                .noneMatch(t -> t.getId().equals(saved.getId())));
    }

    @Test
    public void crossSpaceKnowledgeBlocked() {
        int b = newSpace();
        assertNull(knowledgeService.get(b, 1));
        // 种子已完成任务 103 属空间 1：B 不能把它的成果沉淀进自己空间
        try {
            knowledgeService.depositFromTask(b, 103, null, null);
            fail("跨空间沉淀应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
        KnowledgeEntry e = new KnowledgeEntry();
        e.setTitle("B空间条目");
        e.setCategory("复盘经验");
        e.setContent("仅 B 可见");
        KnowledgeEntry saved = knowledgeService.createManual(b, e);
        assertEquals(Integer.valueOf(b), saved.getSpaceId());
        assertTrue(knowledgeService.list(SEED_SPACE, null, "仅 B 可见").isEmpty());
    }

    @Test
    public void crossSpaceScheduleBlocked() {
        int b = newSpace();
        assertNull(scheduleService.get(b, 1));
        assertFalse(scheduleService.delete(b, 1));
        assertNull(scheduleService.toggle(b, 1, false));
        assertTrue(scheduleService.runs(b, 1).isEmpty());
        assertNotNull("空间 1 的种子定时任务不应被 B 的操作影响", scheduleService.get(SEED_SPACE, 1));
        // B 建定时任务时不能指派空间 1 的员工
        ScheduledTask s = new ScheduledTask();
        s.setName("B的定时任务");
        s.setPreset("DAILY");
        s.setTaskTitle("跨空间指派测试");
        s.setTaskContent("定时生成的内容");
        s.setAssigneeId(1);
        try {
            scheduleService.create(b, s);
            fail("定时任务指派跨空间员工应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
    }

    @Test
    public void scoreRuleIsPerSpace() {
        int b = newSpace();
        // B 首次读取规则：按默认值生成本空间规则（不复用空间 1 的行）
        ScoreRule ruleB = performanceService.getRule(b);
        assertNotNull(ruleB);
        assertEquals(Integer.valueOf(b), ruleB.getSpaceId());
        assertEquals(Integer.valueOf(35), ruleB.getWeightQuality());
        // 改 B 的权重不影响空间 1
        ruleB.setWeightQuality(50);
        assertTrue(performanceService.updateRule(b, ruleB));
        assertEquals(Integer.valueOf(50), performanceService.getRule(b).getWeightQuality());
        assertEquals(Integer.valueOf(35), performanceService.getRule(SEED_SPACE).getWeightQuality());
        // 跨空间绩效详情：员工不存在于 B 空间 → employee 为空，不泄露空间 1 的绩效
        assertNull(performanceService.employeePerf(b, 1).getEmployee());
    }

    @Test
    public void opsSpacesUseRealOwnership() {
        int b = newSpace();
        employeeService.create(b, newEmployee("运营聚合验证员工"));
        taskService.create(newTask("运营聚合验证任务"), b);

        Map<String, Object> rowB = null;
        Map<String, Object> rowSeed = null;
        for (Map<String, Object> row : opsService.spaces()) {
            if (Integer.valueOf(b).equals(row.get("ownerId"))) {
                rowB = row;
            }
            if (Integer.valueOf(SEED_SPACE).equals(row.get("ownerId"))) {
                rowSeed = row;
            }
        }
        assertNotNull("运营空间列表应包含新空间", rowB);
        assertEquals(1, rowB.get("employeeCount"));
        assertEquals(1, rowB.get("taskCount"));
        assertNotNull(rowSeed);
        // 种子空间一行与其实时数据一致（真实归属聚合，而非近似口径）
        assertEquals(employeeService.list(SEED_SPACE).size(), rowSeed.get("employeeCount"));
        assertEquals(taskService.list(SEED_SPACE, null, null).size(), rowSeed.get("taskCount"));
        List<Map<String, Object>> spaces = opsService.spaces();
        assertFalse(spaces.isEmpty());
    }
}
