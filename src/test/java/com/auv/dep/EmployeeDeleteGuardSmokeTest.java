package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.AgentConfigMapper;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.KnowledgeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import com.auv.dep.vo.RankingVO;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 员工归档（软删除）守卫冒烟（Issue #51，CR 修订后口径）：
 * 初版「硬删除 + 删快照」被 CR 否决——快照是 #40 的分配/配置历史审计证据。
 * 现口径：delete = 归档，员工行、快照、配置、绩效全部保留，归档员工退出
 * 在册列表/Router 候选/一切新指派，引用处（定时指派、知识来源、排行榜）
 * 可解析并标注「已归档」。
 * 1. 有进行中任务的员工（种子员工 1 有执行中任务 101）归档被拒且原因明确；
 * 2. 有启用中定时指派的员工归档被拒，停用后可归档，归档后该定时任务不可再启用；
 * 3. 无进行中任务的员工（种子员工 3）可归档：行保留、快照与配置不删、绩效盖戳保留、
 *    排行榜以归档身份保留、知识来源可解析且带归档标记、重复归档返回 false、档案冻结；
 * 4. 已归档员工（种子员工 5）不能被指派/转交/测试运行/被定时任务指派，Router 不派给它。
 */
public class EmployeeDeleteGuardSmokeTest {

    /** 种子数据归属空间（admin 账号 id，Issue #64） */
    private static final int SEED_SPACE = 1;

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

    private EmployeeService employees() {
        return ctx.getBean(EmployeeService.class);
    }

    @Test
    public void archiveWithActiveTasksRejected() {
        try {
            employees().delete(SEED_SPACE, 1);
            fail("有进行中任务的员工应被拒绝归档");
        } catch (IllegalStateException e) {
            assertTrue("拒绝原因应明确指出进行中任务，实际：" + e.getMessage(),
                    e.getMessage().contains("进行中任务"));
        }
        DigitalEmployee e1 = employees().get(SEED_SPACE, 1);
        assertNotNull("被拒后员工应仍在", e1);
        assertFalse("被拒后员工不应被归档", e1.archivedFlag());
    }

    @Test
    public void archiveBlockedByEnabledScheduleAssignment() {
        DigitalEmployee temp = new DigitalEmployee();
        temp.setName("临时巡检员");
        temp.setRoleType("代码审查");
        temp.setSkills("静态分析");
        DigitalEmployee saved = employees().create(SEED_SPACE, temp);

        ScheduleService schedules = ctx.getBean(ScheduleService.class);
        ScheduledTask s = new ScheduledTask();
        s.setName("临时巡检计划");
        s.setPreset("DAILY");
        s.setTaskTitle("临时巡检");
        s.setTaskContent("定时生成的内容");
        s.setAssigneeId(saved.getId());
        ScheduledTask savedSchedule = schedules.create(SEED_SPACE, s);
        assertNotNull(savedSchedule);

        try {
            employees().delete(SEED_SPACE, saved.getId());
            fail("有启用中定时指派的员工应被拒绝归档");
        } catch (IllegalStateException e) {
            assertTrue("拒绝原因应明确指出定时任务，实际：" + e.getMessage(),
                    e.getMessage().contains("定时任务"));
        }

        // 停用定时任务后可归档；归档后引用仍可解析并带归档标记
        schedules.toggle(SEED_SPACE, savedSchedule.getId(), false);
        assertTrue(employees().delete(SEED_SPACE, saved.getId()));
        ScheduledTask after = schedules.get(SEED_SPACE, savedSchedule.getId());
        assertEquals("定时任务的指派员工名应仍可解析", "临时巡检员", after.getAssigneeName());
        assertEquals("定时任务应标注指派员工已归档", Integer.valueOf(1), after.getAssigneeArchived());

        // 归档后不得把该定时任务重新启用（否则后续触发将指向已归档员工）
        try {
            schedules.toggle(SEED_SPACE, savedSchedule.getId(), true);
            fail("指派给已归档员工的定时任务不应被重新启用");
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
    }

    @Test
    public void archivePreservesHistorySnapshotsConfigAndRanking() {
        String name = employees().get(SEED_SPACE, 3).getName();
        String role = employees().get(SEED_SPACE, 3).getRoleType();
        AgentTaskContextMapper contextMapper = ctx.getBean(AgentTaskContextMapper.class);
        int snapshotsBefore = contextMapper.countByEmployeeId(3);
        assertTrue("种子员工 3 应有执行快照", snapshotsBefore > 0);
        AgentConfigMapper configMapper = ctx.getBean(AgentConfigMapper.class);
        assertNotNull("种子员工 3 应有运行配置", configMapper.findByEmployeeId(3));
        PerformanceRecordMapper recordMapper = ctx.getBean(PerformanceRecordMapper.class);
        int recordsBefore = recordMapper.findByEmployeeId(3).size();
        assertTrue("种子员工 3 应有绩效记录", recordsBefore > 0);
        DigitalEmployeeMapper employeeMapper = ctx.getBean(DigitalEmployeeMapper.class);
        int countBefore = employeeMapper.countAll();

        assertTrue(employees().delete(SEED_SPACE, 3));

        DigitalEmployee archived = employees().get(SEED_SPACE, 3);
        assertNotNull("归档后员工行应保留（软删除）", archived);
        assertTrue("归档标记应置位", archived.archivedFlag());
        assertEquals("展示状态应为已归档", "已归档", archived.getAgentStatus());
        assertTrue("在册列表不应再含已归档员工",
                employees().list(SEED_SPACE).stream().noneMatch(e -> Integer.valueOf(3).equals(e.getId())));
        assertEquals("在册计数应减一（运营/看板口径）", countBefore - 1, employeeMapper.countAll());
        assertEquals("执行快照是历史审计证据，必须保留不删（#40）",
                snapshotsBefore, contextMapper.countByEmployeeId(3));
        assertNotNull("运行配置应保留", configMapper.findByEmployeeId(3));

        List<PerformanceRecord> records = recordMapper.findByEmployeeId(3);
        assertEquals("绩效记录应完整保留", recordsBefore, records.size());
        for (PerformanceRecord r : records) {
            assertEquals("记录应盖戳归档姓名", name, r.getEmployeeName());
            assertEquals("记录应盖戳归档岗位", role, r.getEmployeeRole());
        }
        RankingVO rankingRow = ctx.getBean(PerformanceService.class).ranking(SEED_SPACE).stream()
                .filter(v -> Integer.valueOf(3).equals(v.getEmployeeId()))
                .findFirst().orElse(null);
        assertNotNull("排行榜应以归档身份保留已归档员工的历史", rankingRow);
        assertEquals(name, rankingRow.getEmployeeName());
        assertEquals("排行榜行应带归档标记", Integer.valueOf(1), rankingRow.getEmployeeArchived());

        KnowledgeEntry entry = ctx.getBean(KnowledgeService.class).get(SEED_SPACE, 2);
        assertEquals("知识条目来源员工应仍可解析", name, entry.getSourceEmployeeName());
        assertEquals("知识条目来源应带归档标记", Integer.valueOf(1), entry.getSourceEmployeeArchived());

        assertFalse("重复归档应返回 false", employees().delete(SEED_SPACE, 3));
        try {
            DigitalEmployee patch = new DigitalEmployee();
            patch.setId(3);
            patch.setName("改名尝试");
            employees().update(SEED_SPACE, patch);
            fail("已归档员工档案应冻结，不可修改");
        } catch (IllegalStateException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
    }

    @Test
    public void archivedEmployeeCannotReceiveWork() {
        assertTrue("种子员工 5 无进行中任务与定时指派，应可归档", employees().delete(SEED_SPACE, 5));
        TaskService tasks = ctx.getBean(TaskService.class);

        try {
            tasks.assign(SEED_SPACE, 106, 5);
            fail("已归档员工不应被手动指派");
        } catch (IllegalStateException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
        try {
            tasks.changeStatus(SEED_SPACE, 101, "转交", null, null, 5);
            fail("任务不应转交给已归档员工");
        } catch (IllegalStateException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
        AgentService agents = ctx.getBean(AgentService.class);
        try {
            agents.testRun(SEED_SPACE, 5, "自检输入");
            fail("已归档员工不应被测试运行");
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
        try {
            ScheduledTask s = new ScheduledTask();
            s.setName("指向归档员工的计划");
            s.setPreset("DAILY");
            s.setTaskTitle("不应创建");
            s.setTaskContent("内容");
            s.setAssigneeId(5);
            ctx.getBean(ScheduleService.class).create(SEED_SPACE, s);
            fail("定时任务不应指派给已归档员工");
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }

        // Router 派单候选来自在册列表（findAllInSpace 已过滤归档），不得派给已归档员工
        Task t = new Task();
        t.setTitle("文档编写验证任务");
        t.setContent("验证 Router 不派给已归档员工");
        t.setRequiredSkill("文档编写");
        Task created = tasks.create(t, 1);
        assertFalse("Router 不应把任务派给已归档员工 5",
                Integer.valueOf(5).equals(tasks.dispatch(SEED_SPACE, created.getId()).getEmployeeId()));
    }

    @Test
    public void deleteNonexistentReturnsFalse() {
        assertFalse(employees().delete(SEED_SPACE, 99999));
    }

    @Test
    public void archivedEmployeeCannotBeEnabledOrDisabled() {
        // 自备员工并归档（不依赖其他用例的执行顺序）：启用/停用都应明确拒绝，
        // 不得回成功却依然不可用（#286）
        DigitalEmployee e = new DigitalEmployee();
        e.setName("冒烟：归档后启停");
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("doubao-seed-1.6");
        e = employees().create(SEED_SPACE, e);
        assertTrue(employees().delete(SEED_SPACE, e.getId()));

        AgentService agents = ctx.getBean(AgentService.class);
        for (boolean enabled : new boolean[]{true, false}) {
            try {
                agents.setEnabled(SEED_SPACE, e.getId(), enabled);
                fail("已归档员工 setEnabled(" + enabled + ") 应被拒绝");
            } catch (com.auv.dep.common.TaskStateException ex) {
                assertTrue(ex.getMessage().contains("已归档"));
            }
        }
        assertEquals("已归档", employees().get(SEED_SPACE, e.getId()).getAgentStatus());
    }
}
