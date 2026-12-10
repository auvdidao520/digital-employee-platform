package com.auv.dep;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.EmployeeService;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Issue #353 回归：兼容库里 finish_time 混合存储——历史工单是 UTC 文本
 * （{@code yyyy-MM-dd HH:mm:ss}），新工单是 epoch 毫秒整数（Issue #274 口径）。
 * SQLite 直接 ORDER BY finish_time 时按存储类型排序，文本整体排在整数之前，
 * 长期记忆的「近期完成」前三条会被多年前的旧任务占满、漏掉刚验收的任务。
 * 修复后须先统一成同一数值时刻再排序取前 N，同一时刻按 id 倒序稳定排序，
 * finish_time 为 NULL/空的已完成任务排在最后（保持既有不排除口径）。
 */
public class RecentCompletedMixedFinishTimeTest {

    @Rule public final TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();

    @Test
    public void recentCompletedSortsMixedTextAndEpochMillisByInstant() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            int employeeId = employee(ctx);
            JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
            insertCompleted(db, employeeId, "旧任务一", "2021-01-01 00:00:00");
            insertCompleted(db, employeeId, "旧任务二", "2021-06-01 00:00:00");
            insertCompleted(db, employeeId, "旧任务三", "2021-12-01 00:00:00");
            long justFinished = Instant.parse("2026-12-10T00:00:00Z").toEpochMilli();
            insertCompleted(db, employeeId, "刚验收任务", justFinished);

            List<Task> recent = ctx.getBean(TaskMapper.class)
                    .findRecentCompletedByEmployeeId(employeeId, 3);
            assertEquals(Arrays.asList("刚验收任务", "旧任务三", "旧任务二"), titles(recent));

            // 开启长期记忆时派工历史带入刚验收任务；关闭时仍不带入任何历史（验收 3b）
            AgentService agents = ctx.getBean(AgentService.class);
            String history = agents.testRun(1, employeeId, "新派工").getHistoryContext();
            assertTrue("记忆开启应带入刚验收任务: " + history, history.contains("刚验收任务"));
            AgentConfig config = agents.configOf(1, employeeId);
            config.setMemoryEnabled(false);
            agents.saveConfig(1, employeeId, config);
            String noHistory = agents.testRun(1, employeeId, "新派工").getHistoryContext();
            assertFalse("记忆关闭不应带入历史: " + noHistory, noHistory.contains("刚验收任务"));
            assertFalse("记忆关闭不应带入历史: " + noHistory, noHistory.contains("旧任务三"));
        }
    }

    @Test
    public void sameInstantIsStableByIdDescAndNullOrEmptyFinishTimeSortsLast() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            int employeeId = employee(ctx);
            JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
            long base = Instant.parse("2026-01-01T00:00:00Z").toEpochMilli();
            insertCompleted(db, employeeId, "同刻文本", "2026-01-01 00:00:00");
            insertCompleted(db, employeeId, "同刻整数", base);
            insertCompleted(db, employeeId, "同刻毫秒文本", "2026-01-01 00:00:00.123");
            insertCompleted(db, employeeId, "同刻毫秒整数", base + 123L);
            insertCompleted(db, employeeId, "无完成时间", null);
            insertCompleted(db, employeeId, "空完成时间", "");

            List<Task> recent = ctx.getBean(TaskMapper.class)
                    .findRecentCompletedByEmployeeId(employeeId, 10);
            assertEquals(Arrays.asList("同刻毫秒整数", "同刻毫秒文本", "同刻整数", "同刻文本",
                    "空完成时间", "无完成时间"), titles(recent));
        }
    }

    private static int employee(ClassPathXmlApplicationContext ctx) {
        DigitalEmployee e = new DigitalEmployee();
        e.setName("混合时间员工");
        e.setRoleType("代码审查");
        e.setSkills("代码审查");
        e.setBaseModel("test");
        return ctx.getBean(EmployeeService.class).create(1, e).getId();
    }

    private static void insertCompleted(JdbcTemplate db, int employeeId, String title, Object finishTime) {
        db.update("INSERT INTO task (space_id, title, content, priority, status, creator_id,"
                        + " assignee_id, finish_time) VALUES (1, ?, '回归夹具', '中', '已完成', 1, ?, ?)",
                title, employeeId, finishTime);
    }

    private static List<String> titles(List<Task> tasks) {
        List<String> titles = new ArrayList<>();
        for (Task task : tasks) {
            titles.add(task.getTitle());
        }
        return titles;
    }
}
