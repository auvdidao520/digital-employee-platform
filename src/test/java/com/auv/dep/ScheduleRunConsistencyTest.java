package com.auv.dep;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;
import com.auv.dep.mapper.ScheduledTaskMapper;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import org.junit.Before;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.util.Date;
import java.util.List;
import static org.junit.Assert.*;

public class ScheduleRunConsistencyTest {
    @Rule public TemporaryFolder data = TemporaryFolder.builder().assureDeletion().build();
    private ClassPathXmlApplicationContext ctx;
    private ScheduleService schedules;
    private TaskService tasks;
    private ScheduledTaskMapper mapper;
    private JdbcTemplate db;

    @Before public void open() {
        ctx = SmokeTestContext.open(data.getRoot());
        schedules = ctx.getBean(ScheduleService.class);
        tasks = ctx.getBean(TaskService.class);
        mapper = ctx.getBean(ScheduledTaskMapper.class);
        db = new JdbcTemplate(ctx.getBean(DataSource.class));
    }

    @After public void close() {
        if (ctx != null) ctx.close();
    }

    private ScheduledTask due(String name) {
        ScheduledTask plan = new ScheduledTask();
        plan.setName(name);
        plan.setPreset("HOURLY");
        plan.setTaskTitle(name + "：任务");
        plan.setTaskContent("真实临时库测试");
        ScheduledTask saved = schedules.create(1, plan);
        mapper.updateRunTimes(saved.getId(), null, new Date(System.currentTimeMillis()-60_000));
        return schedules.get(1, saved.getId());
    }

    private long copies(ScheduledTask s) {
        return tasks.list(1,null,null).stream().filter(t -> s.getTaskTitle().equals(t.getTitle())).count();
    }

    @Test public void failedHistoryInsertLeavesNoDuplicateAndNextTickCanRecover() {
        ScheduledTask plan = due("执行历史写入故障");
        db.execute("CREATE TRIGGER refuse_test_run BEFORE INSERT ON scheduled_task_run WHEN NEW.schedule_id = " +
                plan.getId() + " BEGIN SELECT RAISE(ABORT, 'fixture forced write failure'); END");
        RuntimeException unexpectedResponse = null;
        try {
            schedules.runDue();
        } catch (RuntimeException error) {
            unexpectedResponse = error;
        } finally {
            db.execute("DROP TRIGGER refuse_test_run");
        }
        assertEquals("failure to record a run must not leave an already-created task", 0, copies(plan));
        assertNull("the scheduler must continue after a failure", unexpectedResponse);
        assertTrue(schedules.runs(1, plan.getId()).isEmpty());
        assertEquals(plan.getNextRunAt(), schedules.get(1, plan.getId()).getNextRunAt());

        schedules.runDue();
        schedules.runDue();
        assertEquals(1, copies(plan));
        assertEquals(1, schedules.runs(1, plan.getId()).size());
    }

    // Issue #371：旧库/种子计划 next_run_at 以 UTC 文本存储，findDue/claimDueRun
    // 拿整数参数与文本列直接比较（SQLite 中整数恒小于文本），到期也永不触发。
    // 同一时刻的文本形态与 epoch 毫秒整数形态都必须能识别到期并成功认领，
    // 且只触发一次；暂停/未来/无效文本计划不得触发或被改动。
    @Test public void legacyUtcTextAndEpochMillisDueTimesBothFireExactlyOnce() {
        // 2020-01-01T00:00:00.123Z，两种存储形态表示同一时刻
        long dueMs = 1577836800123L;
        ScheduledTask textPlan = due("旧文本到期计划");
        ScheduledTask intPlan = due("整数到期计划");
        ScheduledTask pausedPlan = due("暂停文本计划");
        ScheduledTask futurePlan = due("未来文本计划");
        ScheduledTask invalidPlan = due("无效文本计划");
        try {
            db.update("UPDATE scheduled_task SET next_run_at='2020-01-01 00:00:00.123' WHERE id=?", textPlan.getId());
            db.update("UPDATE scheduled_task SET next_run_at=? WHERE id=?", dueMs, intPlan.getId());
            db.update("UPDATE scheduled_task SET enabled=0, next_run_at='2020-01-01 00:00:00.123' WHERE id=?", pausedPlan.getId());
            db.update("UPDATE scheduled_task SET next_run_at='2999-01-01 00:00:00' WHERE id=?", futurePlan.getId());
            db.update("UPDATE scheduled_task SET next_run_at='not-a-time' WHERE id=?", invalidPlan.getId());
            assertEquals("text", db.queryForObject(
                    "SELECT typeof(next_run_at) FROM scheduled_task WHERE id=?", String.class, textPlan.getId()));
            assertEquals("integer", db.queryForObject(
                    "SELECT typeof(next_run_at) FROM scheduled_task WHERE id=?", String.class, intPlan.getId()));
            // 页面读出的到期时刻一致（UTC 文本按 UTC 解析）
            assertEquals(new Date(dueMs), schedules.get(1, textPlan.getId()).getNextRunAt());
            assertEquals(new Date(dueMs), schedules.get(1, intPlan.getId()).getNextRunAt());

            List<Integer> dueIds = new java.util.ArrayList<>();
            for (ScheduledTask s : mapper.findDue(new Date())) dueIds.add(s.getId());
            assertTrue("UTC 文本到期计划应被 findDue 返回", dueIds.contains(textPlan.getId()));
            assertTrue("epoch 毫秒到期计划应被 findDue 返回", dueIds.contains(intPlan.getId()));
            assertFalse(dueIds.contains(pausedPlan.getId()));
            assertFalse(dueIds.contains(futurePlan.getId()));
            assertFalse(dueIds.contains(invalidPlan.getId()));

            schedules.runDue();
            schedules.runDue();
            for (ScheduledTask plan : new ScheduledTask[]{textPlan, intPlan}) {
                assertEquals(plan.getName() + " 只生成一次任务", 1, copies(plan));
                assertEquals(plan.getName() + " 只生成一次运行记录", 1, schedules.runs(1, plan.getId()).size());
                assertTrue(plan.getName() + " next_run_at 应推进到未来",
                        schedules.get(1, plan.getId()).getNextRunAt().after(new Date()));
            }
            for (ScheduledTask plan : new ScheduledTask[]{pausedPlan, futurePlan, invalidPlan}) {
                assertEquals(plan.getName() + " 不应生成任务", 0, copies(plan));
                // 无效文本计划经 service 读取会由类型处理器报错（既有行为），只查原始行
                assertEquals(plan.getName() + " 不应生成运行记录", Integer.valueOf(0), db.queryForObject(
                        "SELECT COUNT(*) FROM scheduled_task_run WHERE schedule_id=?", Integer.class, plan.getId()));
            }
            assertEquals("2020-01-01 00:00:00.123", db.queryForObject(
                    "SELECT next_run_at FROM scheduled_task WHERE id=?", String.class, pausedPlan.getId()));
            assertEquals("2999-01-01 00:00:00", db.queryForObject(
                    "SELECT next_run_at FROM scheduled_task WHERE id=?", String.class, futurePlan.getId()));
            assertEquals("not-a-time", db.queryForObject(
                    "SELECT next_run_at FROM scheduled_task WHERE id=?", String.class, invalidPlan.getId()));
        } finally {
            for (ScheduledTask plan : new ScheduledTask[]{textPlan, intPlan, pausedPlan, futurePlan, invalidPlan}) {
                mapper.deleteById(plan.getId());
            }
        }
    }

    @Test public void aStoredTaskWithNoAssigneeIsNotReportedAsCreationFailure() {
        db.update("UPDATE digital_employee SET status='停用' WHERE space_id=1");
        ScheduledTask plan = due("无员工可派");
        schedules.runDue();
        assertEquals(1,copies(plan));
        List<ScheduledTaskRun> runs = schedules.runs(1,plan.getId());
        assertEquals(1,runs.size());
        assertNotNull(runs.get(0).getTaskId());
        assertTrue(runs.get(0).getResult(),runs.get(0).getResult().startsWith("已生成任务"));
        assertTrue(runs.get(0).getResult(),runs.get(0).getResult().contains("派单"));
    }
}
