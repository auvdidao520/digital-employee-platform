package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.text.SimpleDateFormat;
import java.util.List;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

/**
 * 提交审核时间冒烟（Issue #275）：任务列表须带最近一次「提交审核」步骤的实际时间，
 * 数据总览据此展示与排序，不得再用创建时间冒充；从未提交的任务为 null。
 * 种子任务 102 创建于 2026-11-30 08:00、提交审核留痕在 09:47（均为北京时间展示口径，
 * seed.sql 存 UTC 文本 00:00 / 01:47，Issue #274）；101 从未提交。
 */
public class TaskSubmitTimeSmokeTest {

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
}
