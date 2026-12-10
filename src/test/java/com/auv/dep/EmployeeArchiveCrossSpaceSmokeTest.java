package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.UserService;
import com.auv.dep.vo.RankingVO;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 员工归档 × 空间隔离双空间回归（Issue #51 × #64，PR #81 复核清单第 8 项）：
 * A、B 两空间各有一名同名员工时，归档 A 的员工不得影响 B 的——
 * 1. B 的排行榜仍保留 B 员工且不带归档标记，A 的排行榜以归档身份保留 A 员工；
 * 2. B 的在册计数（countInSpace / 在册列表）不变，A 的在册计数只减自己；
 * 3. 归档守卫只数本空间的启用中定时指派：B 给 B 员工的指派不拦 A 的归档，
 *    但拦得住 B 自己的归档；A 员工归档后 B 的定时指派校验仍只认 B 员工状态。
 */
public class EmployeeArchiveCrossSpaceSmokeTest {

    private static final AtomicInteger SEQ = new AtomicInteger();
    private static final String RUN = String.valueOf(System.currentTimeMillis() % 1000000);
    private static final String SAME_NAME = "双空间同名员工";

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static UserService userService;
    private static EmployeeService employeeService;
    private static TaskService taskService;
    private static ScheduleService scheduleService;
    private static PerformanceService performanceService;
    private static DigitalEmployeeMapper employeeMapper;
    private static PerformanceRecordMapper recordMapper;

    @BeforeClass
    public static void init() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        userService = ctx.getBean(UserService.class);
        employeeService = ctx.getBean(EmployeeService.class);
        taskService = ctx.getBean(TaskService.class);
        scheduleService = ctx.getBean(ScheduleService.class);
        performanceService = ctx.getBean(PerformanceService.class);
        employeeMapper = ctx.getBean(DigitalEmployeeMapper.class);
        recordMapper = ctx.getBean(PerformanceRecordMapper.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    /** 注册一个全新 OWNER，返回其账号 id（即其个人空间标识） */
    private int newSpace() {
        String name = "arc" + RUN + "_" + SEQ.incrementAndGet();
        userService.register(name, "pw123456", "归档双空间回归");
        SysUser u = userService.login(name, "pw123456");
        assertNotNull(u);
        return u.getId();
    }

    private DigitalEmployee newEmployee(int spaceId) {
        DigitalEmployee e = new DigitalEmployee();
        e.setName(SAME_NAME);
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("doubao-seed-1.6");
        return employeeService.create(spaceId, e);
    }

    /** 给员工落一条本空间的绩效记录，使其进入本空间排行榜 */
    private void addRecord(int spaceId, DigitalEmployee employee, double totalScore) {
        Task t = new Task();
        t.setTitle("归档回归任务-" + spaceId);
        t.setContent("双空间归档回归用任务");
        t.setPriority("中");
        Task saved = taskService.create(t, spaceId);
        PerformanceRecord r = new PerformanceRecord();
        r.setSpaceId(spaceId);
        r.setTaskId(saved.getId());
        r.setEmployeeId(employee.getId());
        r.setQualityScore(totalScore);
        r.setEfficiencyScore(totalScore);
        r.setBusinessScore(totalScore);
        r.setComplianceScore(totalScore);
        r.setCostScore(totalScore);
        r.setTotalScore(totalScore);
        recordMapper.insert(r);
    }

    private ScheduledTask newSchedule(String name, DigitalEmployee assignee, int enabled) {
        ScheduledTask s = new ScheduledTask();
        s.setName(name);
        s.setPreset("DAILY");
        s.setTaskTitle(name + "任务");
        s.setTaskContent("双空间归档回归用定时任务");
        s.setAssigneeId(assignee.getId());
        s.setEnabled(enabled);
        return s;
    }

    private RankingVO rankingRow(int spaceId, Integer employeeId) {
        List<RankingVO> ranking = performanceService.ranking(spaceId);
        return ranking.stream()
                .filter(v -> employeeId.equals(v.getEmployeeId()))
                .findFirst().orElse(null);
    }

    @Test
    public void archiveInSpaceADoesNotAffectSameNamedEmployeeInSpaceB() {
        int spaceA = newSpace();
        int spaceB = newSpace();
        DigitalEmployee empA = newEmployee(spaceA);
        DigitalEmployee empB = newEmployee(spaceB);
        addRecord(spaceA, empA, 88.0);
        addRecord(spaceB, empB, 92.0);

        // 前置：两边排行榜各只有自己空间的同名员工，在册计数各 1
        assertNotNull(rankingRow(spaceA, empA.getId()));
        assertNotNull(rankingRow(spaceB, empB.getId()));
        assertEquals(1, employeeMapper.countInSpace(spaceA));
        assertEquals(1, employeeMapper.countInSpace(spaceB));

        // B 空间给 B 员工一条启用中的定时指派：只应拦 B 的归档，不应拦 A 的归档
        ScheduledTask scheduleB = scheduleService.create(spaceB, newSchedule("B空间巡检", empB, 1));
        assertNotNull(scheduleB);

        // 归档 A 员工：守卫计数只数 A 空间，B 的启用中指派不构成拦截
        assertTrue("A 员工归档不应被 B 空间的定时指派拦截",
                employeeService.delete(spaceA, empA.getId()));

        // 1. 排行榜：A 以归档身份保留，B 仍在榜且无归档标记
        RankingVO rowA = rankingRow(spaceA, empA.getId());
        assertNotNull("A 空间排行榜应以归档身份保留 A 员工", rowA);
        assertEquals(Integer.valueOf(1), rowA.getEmployeeArchived());
        RankingVO rowB = rankingRow(spaceB, empB.getId());
        assertNotNull("B 空间排行榜不应因 A 归档丢掉 B 员工", rowB);
        assertEquals(SAME_NAME, rowB.getEmployeeName());
        assertEquals(Integer.valueOf(0), rowB.getEmployeeArchived());

        // 2. 在册计数：A 减为 0，B 不变
        assertEquals(0, employeeMapper.countInSpace(spaceA));
        assertTrue(employeeService.list(spaceA).isEmpty());
        assertEquals("B 的在册计数不应受 A 归档影响", 1, employeeMapper.countInSpace(spaceB));
        assertEquals(1, employeeService.list(spaceB).size());

        // 跨空间归档按未处理返回：A 不能归档 B 的员工
        assertFalse(employeeService.delete(spaceA, empB.getId()));

        // 3. 定时指派校验：B 的守卫仍数得到 B 自己的启用中指派（不被 A 的同名归档干扰）
        try {
            employeeService.delete(spaceB, empB.getId());
            fail("B 员工有启用中的定时指派，应被拒绝归档");
        } catch (IllegalStateException e) {
            assertTrue(e.getMessage().contains("定时任务"));
        }
        // B 仍可给未归档的 B 员工新建指派（停用状态，不拦后续归档）
        assertNotNull(scheduleService.create(spaceB, newSchedule("B空间停用计划", empB, 0)));

        // 停用 B 的启用中指派后可归档；归档后 B 的指派校验按已归档拒绝
        scheduleService.toggle(spaceB, scheduleB.getId(), false);
        assertTrue(employeeService.delete(spaceB, empB.getId()));
        try {
            scheduleService.create(spaceB, newSchedule("B空间归档后计划", empB, 1));
            fail("定时任务不应指派给已归档的 B 员工");
        } catch (IllegalArgumentException e) {
            assertTrue(e.getMessage().contains("已归档"));
        }
    }
}
