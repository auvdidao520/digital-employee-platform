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
