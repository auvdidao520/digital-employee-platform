package com.auv.dep;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.ScheduledTaskMapper;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaDispatchServiceImpl;
import com.auv.dep.service.vika.VikaException;
import com.auv.dep.service.vika.VikaProperties;
import com.auv.dep.service.vika.VikaSessionDetail;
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
        return due(name, null, 60_000);
    }

    private ScheduledTask due(String name, Integer assigneeId, long overdueMs) {
        ScheduledTask plan = new ScheduledTask();
        plan.setName(name);
        plan.setPreset("HOURLY");
        plan.setTaskTitle(name + "：任务");
        plan.setTaskContent("真实临时库测试");
        plan.setAssigneeId(assigneeId);
        ScheduledTask saved = schedules.create(1, plan);
        mapper.updateRunTimes(saved.getId(), null, new Date(System.currentTimeMillis()-overdueMs));
        return schedules.get(1, saved.getId());
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        java.lang.reflect.Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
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

    // Issue #404：同一轮到期扫描里，最早一条指派给已绑定 Vika 的员工（种子小研 #5）
    // 并在同步 chat 上等待长回复时，后面无关的到期计划（未绑定员工小惟 #1）也必须
    // 已经领取登记、生成工单并推进待执行时间，而不是等第一条返回后才轮到它。
    // 放行后两条各只登记一次、第二条完成本地指派。
    @Test public void waitingForVikaReplyDoesNotBlockLaterDuePlans() throws Exception {
        java.util.concurrent.CountDownLatch chatEntered = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch releaseChat = new java.util.concurrent.CountDownLatch(1);
        VikaClient blocking = new VikaClient() {
            @Override public boolean health() { return true; }
            @Override public String createSession(String userId) { return "session-404"; }
            @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                chatEntered.countDown();
                try {
                    if (!releaseChat.await(30, java.util.concurrent.TimeUnit.SECONDS)) {
                        throw new IllegalStateException("test never released the chat");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(e);
                }
                VikaChatResult result = new VikaChatResult();
                result.setSessionId(sessionId);
                result.setMessage("长回复已返回");
                return result;
            }
            @Override public VikaSessionDetail getSession(String sessionId) { return null; }
        };
        VikaProperties props = ctx.getBean(VikaProperties.class);
        setField(props, "apiKey", "test-gateway-token");
        setField(ctx.getBean(VikaDispatchServiceImpl.class), "vikaClient", blocking);
        setField(props, "enabled", true);

        // 种子库两条已到期计划同轮触发并派给小惟，放宽其并发上限避免占满后
        // 本测试的本地计划指派被容量校验拒绝（与 #404 无关的夹具干扰）
        db.update("UPDATE agent_config SET concurrency_limit=10 WHERE space_id=1 AND employee_id=1");
        ScheduledTask boundPlan = due("等长回复计划", 5, 120_000);
        ScheduledTask localPlan = due("无关到期计划", 1, 60_000);

        java.util.concurrent.atomic.AtomicInteger fired = new java.util.concurrent.atomic.AtomicInteger(-1);
        java.util.concurrent.atomic.AtomicReference<Throwable> failure =
                new java.util.concurrent.atomic.AtomicReference<>();
        Thread tick = new Thread(() -> {
            try {
                fired.set(schedules.runDue());
            } catch (Throwable e) {
                failure.set(e);
            }
        }, "schedule-tick-404");
        tick.start();
        try {
            assertTrue("第一条应已进入 Vika 同步等待",
                    chatEntered.await(15, java.util.concurrent.TimeUnit.SECONDS));
            // 第一条仍在等回复：第二条必须已登记、已建工单、待执行时间已推进
            assertEquals("等待期间无关计划应已生成工单", 1, copies(localPlan));
            assertEquals("等待期间无关计划应已登记执行历史", 1, schedules.runs(1, localPlan.getId()).size());
            assertNotNull(schedules.runs(1, localPlan.getId()).get(0).getTaskId());
            assertTrue("等待期间无关计划待执行时间应已推进到未来",
                    schedules.get(1, localPlan.getId()).getNextRunAt().after(new Date()));
        } finally {
            releaseChat.countDown();
            tick.join(30_000);
        }
        assertFalse("本轮扫描应已结束", tick.isAlive());
        assertNull("本轮扫描不应抛错: " + failure.get(), failure.get());
        // 种子库自带两条已到期计划也会计入本轮触发数，只断言本测试两条都在内
        assertTrue("本轮至少触发本测试两条，实际 " + fired.get(), fired.get() >= 2);
        assertEquals(1, copies(boundPlan));
        assertEquals(1, copies(localPlan));
        assertEquals(1, schedules.runs(1, boundPlan.getId()).size());
        List<ScheduledTaskRun> localRuns = schedules.runs(1, localPlan.getId());
        assertEquals(1, localRuns.size());
        assertTrue(localRuns.get(0).getResult(),
                localRuns.get(0).getResult().contains("已指派给员工 #1"));
        // 同一触发点不重复：再扫一轮不新增工单与历史
        schedules.runDue();
        assertEquals(1, copies(boundPlan));
        assertEquals(1, copies(localPlan));
        assertEquals(1, schedules.runs(1, localPlan.getId()).size());
    }

    // Issue #421：Vika 明确拒绝（422，未入队）后工单已按 #395 退回待派发，
    // 定时历史不得再按最初选中的员工写「已指派」；须保留已创建的任务编号，
    // 写明派单被拒绝、工单已退回待派发，且不得重建任务。显式指派与 Router
    // 两条分支同一口径；超时未知不视为明确拒绝，历史仍如实写已指派。
    private void installGateway(VikaClient client) throws Exception {
        VikaProperties props = ctx.getBean(VikaProperties.class);
        setField(props, "apiKey", "test-gateway-token");
        setField(ctx.getBean(VikaDispatchServiceImpl.class), "vikaClient", client);
        setField(props, "enabled", true);
        // 种子到期计划同轮触发，放宽小研并发避免夹具占满名额干扰本用例
        db.update("UPDATE agent_config SET concurrency_limit=10 WHERE space_id=1 AND employee_id=5");
    }

    private VikaClient rejectingGateway() {
        return new VikaClient() {
            @Override public boolean health() { return true; }
            @Override public String createSession(String userId) { return "session-421"; }
            @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                throw new VikaException("Vika 接口 POST /bot/v1/chat 返回 HTTP 422：未入队", 422);
            }
            @Override public VikaSessionDetail getSession(String sessionId) { return null; }
        };
    }

    private void assertRejectedRun(ScheduledTask plan) {
        assertEquals("不得因历史回执重建任务", 1, copies(plan));
        List<ScheduledTaskRun> runs = schedules.runs(1, plan.getId());
        assertEquals(1, runs.size());
        assertNotNull("历史须保留已创建的任务编号", runs.get(0).getTaskId());
        String result = runs.get(0).getResult();
        assertTrue(result, result.startsWith("已生成任务 #" + runs.get(0).getTaskId()));
        assertTrue(result, result.contains("派单被拒绝"));
        assertTrue(result, result.contains("已退回待派发"));
        assertFalse(result, result.contains("已指派给员工"));
        assertFalse(result, result.contains("已分配给"));
        Task task = tasks.detail(1, runs.get(0).getTaskId()).getTask();
        assertEquals("待派发", task.getStatus());
        assertNull(task.getAssigneeId());
        assertNull(task.getVikaSessionId());
    }

    @Test public void explicitAssignRejectedByVikaIsNotReportedAsAssigned() throws Exception {
        installGateway(rejectingGateway());
        ScheduledTask plan = due("显式指派被拒绝计划", 5, 60_000);
        schedules.runDue();
        assertRejectedRun(plan);
        schedules.runDue();
        assertRejectedRun(plan);
    }

    @Test public void routerAssignRejectedByVikaIsNotReportedAsAssigned() throws Exception {
        installGateway(rejectingGateway());
        ScheduledTask plan = due("Router 派单被拒绝计划");
        // 技能命中种子小研 #5（已绑定 Vika），Router 必然选中她
        db.update("UPDATE scheduled_task SET required_skill='文档编写' WHERE id=?", plan.getId());
        schedules.runDue();
        assertRejectedRun(plan);
        schedules.runDue();
        assertRejectedRun(plan);
    }

    // Issue #430：指派已成功持久化，只是最终回执 UPDATE 短暂失败时，初始回执
    // 一直停在「派单结果待核对」。数据库恢复后须能凭原工单的负责人/状态对账
    // 补写回执，且不重建工单、不再次派单。
    @Test public void lateReceiptWriteFailureIsReconciledFromPersistedAssignment() {
        ScheduledTask plan = due("回执写入故障计划", 2, 60_000);
        db.execute("CREATE TRIGGER refuse_test_receipt BEFORE UPDATE ON scheduled_task_run " +
                "WHEN NEW.result LIKE '%已指派给员工 #2%' " +
                "BEGIN SELECT RAISE(ABORT, 'fixture forced receipt failure'); END");
        try {
            schedules.runDue();
        } finally {
            db.execute("DROP TRIGGER refuse_test_receipt");
        }
        assertEquals(1, copies(plan));
        String stuck = db.queryForObject(
                "SELECT result FROM scheduled_task_run WHERE schedule_id=?", String.class, plan.getId());
        assertTrue(stuck, stuck.contains("派单结果待核对"));
        Integer taskId = db.queryForObject(
                "SELECT task_id FROM scheduled_task_run WHERE schedule_id=?", Integer.class, plan.getId());
        Task task = tasks.detail(1, taskId).getTask();
        assertEquals(Integer.valueOf(2), task.getAssigneeId());
        assertEquals("待接单", task.getStatus());

        // 刷新历史即按原工单对账补写；再跑调度也不重建、不重派
        List<ScheduledTaskRun> runs = schedules.runs(1, plan.getId());
        assertEquals(1, runs.size());
        assertTrue(runs.get(0).getResult(), runs.get(0).getResult().contains("已指派给员工 #2"));
        assertFalse(runs.get(0).getResult(), runs.get(0).getResult().contains("待核对"));
        schedules.runDue();
        schedules.runDue();
        assertEquals(1, copies(plan));
        assertEquals(1, schedules.runs(1, plan.getId()).size());
        assertEquals(taskId, schedules.runs(1, plan.getId()).get(0).getTaskId());
    }

    // Issue #430 守卫：工单仍待派发且无负责人时没有「指派已持久化」的证据，
    // 待核对回执不得被补写成已指派；而已补记的回执若工单后来被明确拒绝
    // 退回待派发（#395），须纠正为被拒绝，不能长期误报已指派。
    @Test public void pendingReceiptWithoutPersistedAssignmentIsNotReconciledAsAssigned() {
        ScheduledTask plan = new ScheduledTask();
        plan.setName("对账守卫计划");
        plan.setPreset("HOURLY");
        plan.setTaskTitle("对账守卫计划：任务");
        plan.setTaskContent("真实临时库测试");
        plan = schedules.create(1, plan);
        Task task = new Task();
        task.setTitle("对账守卫工单");
        task.setContent("尚未派单");
        task.setPriority("中");
        Task created = tasks.create(task, 1);
        assertEquals("待派发", created.getStatus());
        assertNull(created.getAssigneeId());

        ScheduledTaskRun pending = new ScheduledTaskRun();
        pending.setSpaceId(1);
        pending.setScheduleId(plan.getId());
        pending.setTaskId(created.getId());
        pending.setResult("已生成任务 #" + created.getId() + "，派单结果待核对");
        mapper.insertRun(pending);
        List<ScheduledTaskRun> runs = schedules.runs(1, plan.getId());
        assertEquals(1, runs.size());
        assertTrue(runs.get(0).getResult(), runs.get(0).getResult().contains("派单结果待核对"));
        assertFalse(runs.get(0).getResult(), runs.get(0).getResult().contains("已指派"));

        db.update("UPDATE scheduled_task_run SET result=? WHERE id=?",
                "已生成任务 #" + created.getId() + "，已指派给员工 #2（回执补记）", pending.getId());
        runs = schedules.runs(1, plan.getId());
        assertTrue(runs.get(0).getResult(), runs.get(0).getResult().contains("派单被拒绝"));
        assertTrue(runs.get(0).getResult(), runs.get(0).getResult().contains("已退回待派发"));
        assertFalse(runs.get(0).getResult(), runs.get(0).getResult().contains("已指派给员工"));
    }

    @Test public void unknownVikaOutcomeIsNotReportedAsRejected() throws Exception {
        installGateway(new VikaClient() {
            @Override public boolean health() { return true; }
            @Override public String createSession(String userId) { return "session-421-unknown"; }
            @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                throw new VikaException("Vika 接口 POST /bot/v1/chat 调用失败：Read timed out");
            }
            @Override public VikaSessionDetail getSession(String sessionId) { return null; }
        });
        ScheduledTask plan = due("Vika 结果未知计划", 5, 60_000);
        schedules.runDue();
        assertEquals(1, copies(plan));
        List<ScheduledTaskRun> runs = schedules.runs(1, plan.getId());
        assertEquals(1, runs.size());
        String result = runs.get(0).getResult();
        assertTrue(result, result.contains("已指派给员工 #5"));
        assertFalse(result, result.contains("派单被拒绝"));
        Task task = tasks.detail(1, runs.get(0).getTaskId()).getTask();
        assertEquals("执行中", task.getStatus());
        assertEquals(Integer.valueOf(5), task.getAssigneeId());
        assertEquals("session-421-unknown", task.getVikaSessionId());
    }
}
