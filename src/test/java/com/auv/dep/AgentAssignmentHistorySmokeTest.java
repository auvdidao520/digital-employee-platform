package com.auv.dep;

import com.auv.dep.common.TaskInputException;
import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.TaskService;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class AgentAssignmentHistorySmokeTest {
    @Rule public final TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();

    @Test
    public void transferredTaskDoesNotRefundConsumedDailyCapacity() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            int a = employee(ctx, "甲", 1), b = employee(ctx, "乙", 4);
            TaskService tasks = ctx.getBean(TaskService.class);
            int id = task(tasks, "当天工单");
            tasks.assign(1, id, a);
            tasks.changeStatus(1, id, "转交", null, null, b);
            assertEquals(1, ctx.getBean(AgentTaskContextMapper.class).countTodayAssignments(a));
            try {
                tasks.assign(1, task(tasks, "新工单"), a);
                fail("原员工已用完今日配额");
            } catch (IllegalStateException e) {
                assertTrue(e.getMessage().contains("每日任务上限"));
            }
        }
    }

    @Test
    public void transferToCurrentAssigneeIsRejectedWithoutResettingExecution() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            int a = employee(ctx, "甲", 4), b = employee(ctx, "乙", 4);
            TaskService tasks = ctx.getBean(TaskService.class);
            int id = task(tasks, "同负责人转交");
            tasks.assign(1, id, a);
            tasks.changeStatus(1, id, "接单", null, null, null);
            try {
                tasks.changeStatus(1, id, "转交", null, null, a);
                fail("转交给当前负责人应被拒绝");
            } catch (TaskInputException e) {
                assertTrue(e.getMessage().contains("新负责人与当前负责人相同"));
            }
            Task current = tasks.detail(1, id).getTask();
            assertEquals(Integer.valueOf(a), current.getAssigneeId());
            assertEquals("执行中", current.getStatus());
            assertEquals(Integer.valueOf(0), current.getTransferCount());

            Task transferred = tasks.changeStatus(1, id, "转交", null, null, b);
            assertEquals(Integer.valueOf(b), transferred.getAssigneeId());
            assertEquals("待接单", transferred.getStatus());
            assertEquals(Integer.valueOf(1), transferred.getTransferCount());
        }
    }

    @Test
    public void upgradeAndTransfersKeepEveryAssignmentSnapshot() throws Exception {
        int id, a, b;
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            a = employee(ctx, "甲", 4);
            b = employee(ctx, "乙", 4);
            TaskService tasks = ctx.getBean(TaskService.class);
            id = task(tasks, "多次交接");
            tasks.assign(1, id, a);
            try (Connection c = ctx.getBean(DataSource.class).getConnection();
                 Statement s = c.createStatement()) {
                s.execute("DROP TRIGGER IF EXISTS record_agent_assignment");
                s.execute("DROP TABLE IF EXISTS agent_task_context_history");
            }
        }
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            AgentService agents = ctx.getBean(AgentService.class);
            tasks.changeStatus(1, id, "转交", null, null, b);
            AgentConfig config = agents.configOf(1, a);
            config.setSystemPrompt("甲新版");
            agents.saveConfig(1, a, config);
            tasks.changeStatus(1, id, "转交", null, null, a);
            assertEquals("甲新版", agents.contextOfTask(id).getSystemPrompt());
            assertEquals(2, ctx.getBean(AgentTaskContextMapper.class).countByEmployeeId(a));
            try (Connection c = ctx.getBean(DataSource.class).getConnection();
                 PreparedStatement s = c.prepareStatement(
                         "SELECT system_prompt, create_time FROM agent_task_context_history WHERE task_id=? ORDER BY id")) {
                s.setInt(1, id);
                try (ResultSet r = s.executeQuery()) {
                    for (String prompt : new String[]{"甲初版", "乙初版", "甲新版"}) {
                        assertTrue(r.next());
                        assertEquals(prompt, r.getString("system_prompt"));
                        assertTrue(r.getString("create_time").length() > 0);
                    }
                    assertFalse(r.next());
                }
            }
        }
    }

    /**
     * Issue #368 回归：每日派工上限按北京时间（GMT+8）分日，与宿主/JVM 时区无关。
     * 历史快照（agent_task_context_history.create_time）与无快照旧工单
     * （task.create_time 且无 agent_task_context 行）都计入；两种存储形态
     * （UTC 文本、epoch 毫秒整数，见 UtcDateTypeHandler）都须识别。
     * 本用例须在宿主 TZ=UTC 与 TZ=Asia/Shanghai 下都通过。
     */
    @Test
    public void dailyLimitCountsByBeijingDayForSnapshotsAndLegacyTasks() throws Exception {
        ZoneId beijing = ZoneId.of("Asia/Shanghai");
        LocalDate today = LocalDate.now(beijing);
        Instant todayStart = today.atStartOfDay(beijing).toInstant();
        Instant today0030 = today.atTime(0, 30).atZone(beijing).toInstant();
        Instant yesterday2359 = today.minusDays(1).atTime(23, 59).atZone(beijing).toInstant();
        Instant tomorrowStart = today.plusDays(1).atStartOfDay(beijing).toInstant();
        TimeZone original = TimeZone.getDefault();
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            AgentTaskContextMapper mapper = ctx.getBean(AgentTaskContextMapper.class);
            // 历史快照：UTC 文本形态，边界两侧
            int snapTextToday = employee(ctx, "快照文本今日", 4);
            insertHistory(ctx, snapTextToday, utcText(today0030));
            int snapTextYesterday = employee(ctx, "快照文本昨日", 4);
            insertHistory(ctx, snapTextYesterday, utcText(yesterday2359));
            int snapTextBoundary = employee(ctx, "快照文本边界", 4);
            insertHistory(ctx, snapTextBoundary, utcText(todayStart));
            insertHistory(ctx, snapTextBoundary, utcText(tomorrowStart));
            // 历史快照：epoch 毫秒整数形态，边界两侧
            int snapMillisToday = employee(ctx, "快照毫秒今日", 4);
            insertHistory(ctx, snapMillisToday, today0030.toEpochMilli());
            int snapMillisYesterday = employee(ctx, "快照毫秒昨日", 4);
            insertHistory(ctx, snapMillisYesterday, yesterday2359.toEpochMilli());
            // 无快照旧工单：UTC 文本与毫秒整数，边界两侧
            int legacyTextToday = employee(ctx, "旧单文本今日", 4);
            insertLegacyTask(ctx, legacyTextToday, utcText(today0030));
            int legacyTextYesterday = employee(ctx, "旧单文本昨日", 4);
            insertLegacyTask(ctx, legacyTextYesterday, utcText(yesterday2359));
            int legacyMillisToday = employee(ctx, "旧单毫秒今日", 4);
            insertLegacyTask(ctx, legacyMillisToday, today0030.toEpochMilli());
            int legacyMillisYesterday = employee(ctx, "旧单毫秒昨日", 4);
            insertLegacyTask(ctx, legacyMillisYesterday, yesterday2359.toEpochMilli());
            // 有当前快照的工单只按快照计一次，不与 task 行重复计
            int withSnapshot = employee(ctx, "有快照不重复", 4);
            int taskId = insertLegacyTask(ctx, withSnapshot, utcText(today0030));
            insertCurrentContext(ctx, taskId, withSnapshot, utcText(today0030));

            int[][] expected = {
                    {snapTextToday, 1}, {snapTextYesterday, 0}, {snapTextBoundary, 1},
                    {snapMillisToday, 1}, {snapMillisYesterday, 0},
                    {legacyTextToday, 1}, {legacyTextYesterday, 0},
                    {legacyMillisToday, 1}, {legacyMillisYesterday, 0},
                    {withSnapshot, 1},
            };
            for (String zone : new String[]{"UTC", "Asia/Shanghai", "America/Los_Angeles"}) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                for (int[] pair : expected) {
                    assertEquals("JVM 时区 " + zone + " 下员工 " + pair[0] + " 今日分配数",
                            pair[1], mapper.countTodayAssignments(pair[0]));
                }
            }
        } finally {
            TimeZone.setDefault(original);
        }
    }

    /** Issue #368：昨日 23:59（北京时间）的派工不占今日额度，未达限不误拦；
     * 今日 00:30 的派工占满额度 1 时，第二单按每日上限拒绝。 */
    @Test
    public void dailyLimitEnforcementFollowsBeijingDay() throws Exception {
        ZoneId beijing = ZoneId.of("Asia/Shanghai");
        LocalDate today = LocalDate.now(beijing);
        Instant today0030 = today.atTime(0, 30).atZone(beijing).toInstant();
        Instant yesterday2359 = today.minusDays(1).atTime(23, 59).atZone(beijing).toInstant();
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            int yesterdayOnly = employee(ctx, "昨日派工", 1);
            insertHistory(ctx, yesterdayOnly, utcText(yesterday2359));
            tasks.assign(1, task(tasks, "今日新单"), yesterdayOnly);
            assertEquals(1, ctx.getBean(AgentTaskContextMapper.class)
                    .countTodayAssignments(yesterdayOnly));

            int todayFull = employee(ctx, "今日已满", 1);
            insertHistory(ctx, todayFull, today0030.toEpochMilli());
            try {
                tasks.assign(1, task(tasks, "超限新单"), todayFull);
                fail("今日 00:30 已派工占满每日上限 1，应拒绝第二单");
            } catch (IllegalStateException e) {
                assertTrue(e.getMessage().contains("每日任务上限"));
            }
        }
    }

    private static String utcText(Instant instant) {
        return DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")
                .withZone(ZoneOffset.UTC).format(instant);
    }

    private static int historySeq = 920000;
    private static int legacyTaskSeq = 910000;

    private static void insertHistory(ClassPathXmlApplicationContext ctx, int employeeId,
                                      Object createTime) throws Exception {
        int seq = ++historySeq;
        try (Connection c = ctx.getBean(DataSource.class).getConnection();
             PreparedStatement s = c.prepareStatement(
                     "INSERT INTO agent_task_context_history (id, space_id, task_id, employee_id, create_time)"
                             + " VALUES (?, 1, ?, ?, ?)")) {
            s.setInt(1, seq);
            s.setInt(2, seq);
            s.setInt(3, employeeId);
            s.setObject(4, createTime);
            s.executeUpdate();
        }
    }

    private static int insertLegacyTask(ClassPathXmlApplicationContext ctx, int employeeId,
                                        Object createTime) throws Exception {
        int id = ++legacyTaskSeq;
        try (Connection c = ctx.getBean(DataSource.class).getConnection();
             PreparedStatement s = c.prepareStatement(
                     "INSERT INTO task (id, space_id, title, content, priority, status,"
                             + " creator_id, assignee_id, create_time)"
                             + " VALUES (?, 1, '旧工单', '无快照旧工单', '中', '已完成', 1, ?, ?)")) {
            s.setInt(1, id);
            s.setInt(2, employeeId);
            s.setObject(3, createTime);
            s.executeUpdate();
        }
        return id;
    }

    private static void insertCurrentContext(ClassPathXmlApplicationContext ctx, int taskId,
                                             int employeeId, Object createTime) throws Exception {
        try (Connection c = ctx.getBean(DataSource.class).getConnection();
             PreparedStatement s = c.prepareStatement(
                     "INSERT INTO agent_task_context (space_id, task_id, employee_id, create_time)"
                             + " VALUES (1, ?, ?, ?)")) {
            s.setInt(1, taskId);
            s.setInt(2, employeeId);
            s.setObject(3, createTime);
            s.executeUpdate();
        }
    }

    private static int employee(ClassPathXmlApplicationContext ctx, String name, int daily) {
        DigitalEmployee e = new DigitalEmployee();
        e.setName(name);
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("test");
        int id = ctx.getBean(EmployeeService.class).create(1, e).getId();
        AgentService agents = ctx.getBean(AgentService.class);
        AgentConfig config = agents.configOf(1, id);
        config.setSystemPrompt(name + "初版");
        config.setDailyTaskLimit(daily);
        agents.saveConfig(1, id, config);
        return id;
    }

    private static int task(TaskService tasks, String title) {
        Task draft = new Task();
        draft.setTitle(title);
        draft.setContent("隔离数据库工单");
        draft.setPriority("中");
        return tasks.create(draft, 1).getId();
    }
}
