package com.auv.dep;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.ScheduledTaskMapper;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;

import java.util.Calendar;
import java.util.Date;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 定时任务冒烟（总纲 #32 PR-B）：真实 Spring + MyBatis + SQLite 链路——
 * 预设归一与下次执行计算、非法 cron 拦截、到期触发走既有派单链路并留执行历史、停用不触发。
 * 每个测试类使用独立临时数据库，关闭上下文后由 JUnit 清理。
 */
public class ScheduleSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static ScheduleService scheduleService;
    private static TaskService taskService;
    private static ScheduledTaskMapper scheduleMapper;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        scheduleService = ctx.getBean(ScheduleService.class);
        taskService = ctx.getBean(TaskService.class);
        scheduleMapper = ctx.getBean(ScheduledTaskMapper.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    private ScheduledTask base(String name) {
        ScheduledTask s = new ScheduledTask();
        s.setName(name);
        s.setPreset("DAILY");
        s.setTaskTitle(name + "·生成任务");
        s.setTaskContent("定时生成的内容");
        s.setRequiredSkill("静态分析");
        return s;
    }

    @Test
    public void presetNormalizesCronAndComputesNext() {
        ScheduledTask saved = scheduleService.create(1, base("每日巡检-测试"));
        assertEquals("0 0 9 * * *", saved.getCronExpr());
        assertNotNull(saved.getNextRunAt());
        assertTrue(saved.getNextRunAt().after(new Date()));
        scheduleService.delete(1, saved.getId());
    }

    @Test
    public void invalidCronRejected() {
        ScheduledTask s = base("坏cron-测试");
        s.setPreset("CUSTOM");
        s.setCronExpr("not a cron");
        try {
            scheduleService.create(1, s);
            fail("非法 cron 应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
    }

    @Test
    public void blankTaskTitleRejectedOnCreateAndUpdate() {
        int before = scheduleService.list(1).size();
        ScheduledTask blank = base("全空格标题-测试");
        blank.setTaskTitle("   ");
        try {
            scheduleService.create(1, blank);
            fail("全空格 taskTitle 创建应被拒绝");
        } catch (IllegalArgumentException expected) {
            assertEquals("任务标题不能为空", expected.getMessage());
        }
        assertEquals("被拒的创建不得落库", before, scheduleService.list(1).size());

        ScheduledTask saved = scheduleService.create(1, base("全空格标题更新-测试"));
        try {
            ScheduledTask changed = base("全空格标题更新-已改");
            changed.setId(saved.getId());
            changed.setTaskTitle(" \t ");
            try {
                scheduleService.update(1, changed);
                fail("全空格 taskTitle 更新应被拒绝");
            } catch (IllegalArgumentException expected) {
                assertEquals("任务标题不能为空", expected.getMessage());
            }
            assertEquals("被拒的更新须保留原标题",
                    saved.getTaskTitle(), scheduleService.get(1, saved.getId()).getTaskTitle());
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void dueScheduleFiresThroughDispatchChain() {
        ScheduledTask saved = scheduleService.create(1, base("到期触发-测试"));
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.MINUTE, -5);
        scheduleMapper.updateRunTimes(saved.getId(), null, cal.getTime());
        int before = taskService.list(1, null, null).size();
        int fired = scheduleService.runDue();
        assertTrue(fired >= 1);
        List<Task> after = taskService.list(1, null, null);
        assertEquals(before + 1, after.size());
        Task generated = null;
        for (Task t : after) {
            if ((saved.getName() + "·生成任务").equals(t.getTitle())) {
                generated = t;
            }
        }
        assertNotNull(generated);
        assertNotEquals("待派发", generated.getStatus());
        assertFalse(scheduleService.runs(1, saved.getId()).isEmpty());
        ScheduledTask reloaded = scheduleService.get(1, saved.getId());
        assertNotNull(reloaded.getLastRunAt());
        assertTrue(reloaded.getNextRunAt().after(new Date()));
    }

    @Test
    public void quarantinedScheduleDoesNotRunOrAdvance() {
        ScheduledTask saved = scheduleService.create(1, base("待认领定时任务-测试"));
        Date due = new Date(System.currentTimeMillis() - 60_000);
        scheduleMapper.updateRunTimes(saved.getId(), null, due);
        JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
        // Same state as an enabled legacy schedule parked by the space migration.
        db.update("UPDATE scheduled_task SET space_id = 0 WHERE id = ?", saved.getId());
        try {
            int before = taskService.list(0, null, null).size();
            scheduleService.runDue();
            assertEquals("a quarantined schedule must not create tasks",
                    before, taskService.list(0, null, null).size());
            assertTrue("a quarantined schedule must not record an execution",
                    scheduleMapper.findRuns(saved.getId()).isEmpty());
            ScheduledTask reloaded = scheduleMapper.findById(saved.getId());
            assertEquals("the original due time is kept for manual claim", due, reloaded.getNextRunAt());
        } finally {
            scheduleMapper.deleteById(saved.getId());
        }
    }


    @Test
    public void editingAPausedScheduleDoesNotEnableIt() {
        ScheduledTask saved = scheduleService.create(1, base("保持停用-测试"));
        try {
            scheduleService.toggle(1, saved.getId(), false);
            ScheduledTask changed = base("停用后改名");
            changed.setId(saved.getId());
            assertEquals("PUT without enabled must preserve the last confirmed state",
                    Integer.valueOf(0), scheduleService.update(1, changed).getEnabled());
            assertEquals(Integer.valueOf(0), scheduleService.get(1, saved.getId()).getEnabled());
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void renamingAnOverdueScheduleKeepsThePendingRun() {
        ScheduledTask hourly = base("到期改名-测试");
        hourly.setPreset("HOURLY");
        ScheduledTask saved = scheduleService.create(1, hourly);
        try {
            Date due = new Date(System.currentTimeMillis() - 60_000);
            scheduleMapper.updateRunTimes(saved.getId(), null, due);
            ScheduledTask renamed = base("到期改名-已改");
            renamed.setPreset("HOURLY");
            renamed.setId(saved.getId());
            ScheduledTask updated = scheduleService.update(1, renamed);
            assertEquals("renaming must not skip the overdue occurrence",
                    due, updated.getNextRunAt());
            int fired = scheduleService.runDue();
            assertTrue(fired >= 1);
            assertFalse(scheduleService.runs(1, saved.getId()).isEmpty());
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void changingFrequencyRecomputesNextRun() {
        ScheduledTask hourly = base("改频率-测试");
        hourly.setPreset("HOURLY");
        ScheduledTask saved = scheduleService.create(1, hourly);
        try {
            Date due = new Date(System.currentTimeMillis() - 60_000);
            scheduleMapper.updateRunTimes(saved.getId(), null, due);
            ScheduledTask changed = base("改频率-测试");
            changed.setPreset("DAILY");
            changed.setId(saved.getId());
            ScheduledTask updated = scheduleService.update(1, changed);
            assertNotEquals("a real frequency change must not keep the old rule's due time",
                    due, updated.getNextRunAt());
            assertTrue(updated.getNextRunAt().after(new Date()));
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void repeatEnableOfOverdueScheduleKeepsPendingRun() {
        ScheduledTask saved = scheduleService.create(1, base("重复启用到期-测试"));
        try {
            Date due = new Date(System.currentTimeMillis() - 60_000);
            scheduleMapper.updateRunTimes(saved.getId(), null, due);
            ScheduledTask toggled = scheduleService.toggle(1, saved.getId(), true);
            assertEquals("repeat enable must not skip the overdue occurrence",
                    due, toggled.getNextRunAt());
            assertEquals(Integer.valueOf(1), toggled.getEnabled());
            int fired = scheduleService.runDue();
            assertTrue(fired >= 1);
            assertFalse(scheduleService.runs(1, saved.getId()).isEmpty());
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void enablingADisabledScheduleRecomputesNextRun() {
        ScheduledTask saved = scheduleService.create(1, base("停用后启用-测试"));
        try {
            scheduleService.toggle(1, saved.getId(), false);
            Date stale = new Date(System.currentTimeMillis() - 60_000);
            scheduleMapper.updateRunTimes(saved.getId(), null, stale);
            ScheduledTask toggled = scheduleService.toggle(1, saved.getId(), true);
            assertEquals(Integer.valueOf(1), toggled.getEnabled());
            assertNotEquals("disabled->enabled must recompute, not keep the stale due time",
                    stale, toggled.getNextRunAt());
            assertTrue(toggled.getNextRunAt().after(new Date()));
        } finally {
            scheduleService.delete(1, saved.getId());
        }
    }

    @Test
    public void disabledScheduleDoesNotFire() {
        ScheduledTask saved = scheduleService.create(1, base("停用不触发-测试"));
        scheduleService.toggle(1, saved.getId(), false);
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.MINUTE, -5);
        scheduleMapper.updateRunTimes(saved.getId(), null, cal.getTime());
        int before = taskService.list(1, null, null).size();
        scheduleService.runDue();
        assertEquals(before, taskService.list(1, null, null).size());
        scheduleService.delete(1, saved.getId());
    }
}
