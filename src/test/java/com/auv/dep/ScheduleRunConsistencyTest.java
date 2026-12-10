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
