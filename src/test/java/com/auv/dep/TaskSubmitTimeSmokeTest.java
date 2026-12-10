package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaSyncService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * 提交审核时间冒烟（Issue #275）：任务列表须带最近一次「提交审核」步骤的实际时间，
 * 数据总览据此展示与排序，不得再用创建时间冒充；从未提交的任务为 null。
 * 种子任务 102 创建于 2026-11-30 08:00、提交审核留痕在 09:47（均为北京时间展示口径，
 * seed.sql 存 UTC 文本 00:00 / 01:47，Issue #274）；101 从未提交。
 */
public class TaskSubmitTimeSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    @Rule
    public final TemporaryFolder legacyDir = TemporaryFolder.builder().assureDeletion().build();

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

    private Task seedTask(int id) {
        List<Task> tasks = ctx.getBean(TaskService.class).list(1, null, null);
        for (Task t : tasks) {
            if (t.getId() == id) {
                return t;
            }
        }
        throw new AssertionError("种子任务不存在: " + id);
    }

    @Test
    public void submitTimeComesFromStepRecordNotCreateTime() {
        Task submitted = seedTask(102);
        assertNotNull("已提交审核的任务应有实际提交时间", submitted.getSubmitTime());
        // 按展示口径（@JsonFormat GMT+8）格式化：存储为 UTC 时刻，
        // 不钉时区会随 JVM 默认时区漂移（UTC 的 CI 里差 8 小时，Issue #362）。
        SimpleDateFormat beijing = new SimpleDateFormat("yyyy-MM-dd HH:mm");
        beijing.setTimeZone(TimeZone.getTimeZone("GMT+8"));
        assertEquals("2026-11-30 09:47", beijing.format(submitted.getSubmitTime()));
        assertEquals("2026-11-30 08:00", beijing.format(submitted.getCreateTime()));
    }

    @Test
    public void neverSubmittedTaskHasNoSubmitTime() {
        assertNull("从未提交审核的任务 submitTime 应为 null", seedTask(101).getSubmitTime());
    }

    /** Issue #401：Vika 回报转入待审核时须记本轮提交时间（系统步骤文案不含「提交审核」）。 */
    @Test
    public void vikaResultRecordsSubmitTimeOnEnteringReview() {
        TaskService tasks = ctx.getBean(TaskService.class);
        Task task = new Task();
        task.setTitle("Vika 提交时间回归");
        int id = tasks.create(task, 1).getId();
        new JdbcTemplate(ctx.getBean(DataSource.class)).update(
                "UPDATE task SET status='执行中', assignee_id=1, vika_session_id='submit-time-run' WHERE id=?", id);
        VikaChatResult reply = new VikaChatResult();
        reply.setSessionId("submit-time-run");
        reply.setResponseId("submit-time-response");
        reply.setMessage("Vika 执行结果");
        long before = System.currentTimeMillis();
        ctx.getBean(VikaSyncService.class).ingestChatResult(id, reply);
        long after = System.currentTimeMillis();
        Task submitted = tasks.detail(1, id).getTask();
        assertEquals("待审核", submitted.getStatus());
        assertNotNull("Vika 转入待审核应记提交时间", submitted.getSubmitTime());
        // 存储为 UTC 时刻（秒级精度），放宽 2 秒容差核对落时窗口
        assertTrue(submitted.getSubmitTime().getTime() >= before - 2000
                && submitted.getSubmitTime().getTime() <= after + 2000);
    }

    /** Issue #401：普通步骤提到「提交审核」不改时间；手动提交记时，打回后本轮时间清空。 */
    @Test
    public void ordinaryStepMentioningSubmitDoesNotMoveSubmitTime() {
        TaskService tasks = ctx.getBean(TaskService.class);
        Date seedSubmit = seedTask(102).getSubmitTime();
        tasks.addStep(1, 102, "等截图，确认已提交审核的附件位置");
        assertEquals("普通备注不应改提交时间", seedSubmit, seedTask(102).getSubmitTime());

        Task task = new Task();
        task.setTitle("手动提交时间回归");
        int id = tasks.create(task, 1).getId();
        new JdbcTemplate(ctx.getBean(DataSource.class)).update(
                "UPDATE task SET status='执行中', assignee_id=1 WHERE id=?", id);
        Task submitted = tasks.changeStatus(1, id, "提交", null, "成果", null);
        assertEquals("待审核", submitted.getStatus());
        assertNotNull("手动提交应记提交时间", submitted.getSubmitTime());
        tasks.addStep(1, id, "等截图，确认已提交审核的附件位置");
        assertEquals(submitted.getSubmitTime(), tasks.detail(1, id).getTask().getSubmitTime());
        Task rejected = tasks.changeStatus(1, id, "打回", null, null, null);
        assertEquals("执行中", rejected.getStatus());
        assertNull("打回进入新一轮后不应保留上一轮提交时间", rejected.getSubmitTime());
    }

    /** Issue #401 存量库：补列回填只认系统步骤原文，普通备注不得冒充提交事件。 */
    @Test
    public void legacyBackfillIgnoresOrdinaryRemarkSteps() {
        try (ClassPathXmlApplicationContext legacy = SmokeTestContext.open(legacyDir.getRoot())) {
            JdbcTemplate sql = new JdbcTemplate(legacy.getBean(DataSource.class));
            sql.update("INSERT INTO task_step (space_id, task_id, content, step_time) VALUES"
                    + " (1, 102, '等截图，确认已提交审核的附件位置', '2026-12-01 00:00:00')");
            sql.update("UPDATE task SET status='待审核' WHERE id=101");
            sql.update("INSERT INTO task_step (space_id, task_id, content, step_time) VALUES"
                    + " (1, 101, 'Vika 执行完成，任务转入待审核，等待主管验收结算', '2026-11-30 06:00:00'),"
                    + " (1, 101, '确认已提交审核', '2026-12-01 00:00:00')");
            sql.execute("ALTER TABLE task DROP COLUMN submit_time");
        }
        try (ClassPathXmlApplicationContext reopened = SmokeTestContext.open(legacyDir.getRoot())) {
            List<Task> tasks = reopened.getBean(TaskService.class).list(1, null, null);
            SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd HH:mm");
            utc.setTimeZone(TimeZone.getTimeZone("UTC"));
            for (Task t : tasks) {
                if (t.getId() == 102) {
                    assertEquals("2026-11-30 01:47", utc.format(t.getSubmitTime()));
                }
                if (t.getId() == 101) {
                    assertEquals("2026-11-30 06:00", utc.format(t.getSubmitTime()));
                }
            }
        }
    }
}
