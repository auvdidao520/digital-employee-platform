package com.auv.dep;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.ScheduledTaskMapper;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.io.File;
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
 * 注意：会删除并重建项目根目录下 data/dep.db（与既有冒烟测试一致）。
 */
public class ScheduleSmokeTest {

    private static ClassPathXmlApplicationContext ctx;
    private static ScheduleService scheduleService;
    private static TaskService taskService;
    private static ScheduledTaskMapper scheduleMapper;

    @BeforeClass
    public static void startFresh() {
        String[] suffixes = {"", "-journal", "-wal", "-shm"};
        for (String s : suffixes) {
            File f = new File("data/dep.db" + s);
            if (f.exists() && !f.delete()) {
                throw new IllegalStateException("无法删除旧数据文件：" + f);
            }
        }
        ctx = new ClassPathXmlApplicationContext("spring.xml");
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
        ScheduledTask saved = scheduleService.create(base("每日巡检-测试"));
        assertEquals("0 0 9 * * *", saved.getCronExpr());
        assertNotNull(saved.getNextRunAt());
        assertTrue(saved.getNextRunAt().after(new Date()));
        scheduleService.delete(saved.getId());
    }

    @Test
    public void invalidCronRejected() {
        ScheduledTask s = base("坏cron-测试");
        s.setPreset("CUSTOM");
        s.setCronExpr("not a cron");
        try {
            scheduleService.create(s);
            fail("非法 cron 应被拒绝");
        } catch (IllegalArgumentException expected) {
            // 预期
        }
    }

    @Test
    public void dueScheduleFiresThroughDispatchChain() {
        ScheduledTask saved = scheduleService.create(base("到期触发-测试"));
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.MINUTE, -5);
        scheduleMapper.updateRunTimes(saved.getId(), null, cal.getTime());
        int before = taskService.list(null, null).size();
        int fired = scheduleService.runDue();
        assertTrue(fired >= 1);
        List<Task> after = taskService.list(null, null);
        assertEquals(before + 1, after.size());
        Task generated = null;
        for (Task t : after) {
            if ((saved.getName() + "·生成任务").equals(t.getTitle())) {
                generated = t;
            }
        }
        assertNotNull(generated);
        assertNotEquals("待派发", generated.getStatus());
        assertFalse(scheduleService.runs(saved.getId()).isEmpty());
        ScheduledTask reloaded = scheduleService.get(saved.getId());
        assertNotNull(reloaded.getLastRunAt());
        assertTrue(reloaded.getNextRunAt().after(new Date()));
    }

    @Test
    public void disabledScheduleDoesNotFire() {
        ScheduledTask saved = scheduleService.create(base("停用不触发-测试"));
        scheduleService.toggle(saved.getId(), false);
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.MINUTE, -5);
        scheduleMapper.updateRunTimes(saved.getId(), null, cal.getTime());
        int before = taskService.list(null, null).size();
        scheduleService.runDue();
        assertEquals(before, taskService.list(null, null).size());
        scheduleService.delete(saved.getId());
    }
}
