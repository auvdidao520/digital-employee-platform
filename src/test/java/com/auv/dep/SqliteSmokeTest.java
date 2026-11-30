package com.auv.dep;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * SQLite 冒烟测试（Issue #12）：在真实 Spring + MyBatis + SQLite 链路上验证——
 * 1. 空库启动自动建表灌种子，admin 可登录；
 * 2. 任务列表能查到种子任务；
 * 3. 任务 102 走「审核通过」后绩效结算真实写入 performance_record；
 * 4. 关闭并重开上下文（模拟重启）后数据仍在且种子未重复导入。
 *
 * 每个测试类使用独立临时数据库，关闭上下文后由 JUnit 清理。
 */
public class SqliteSmokeTest {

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

    @Test
    public void seedLoadedAndAdminLogin() {
        UserService userService = ctx.getBean(UserService.class);
        SysUser admin = userService.login("admin", "123456");
        assertNotNull("种子用户 admin 应能登录", admin);
        assertEquals("auv", admin.getRealName());
    }

    @Test
    public void taskListReturnsSeedTasks() {
        TaskService taskService = ctx.getBean(TaskService.class);
        List<Task> tasks = taskService.list(1, null, null);
        assertTrue("种子任务至少 6 条，实际 " + tasks.size(), tasks.size() >= 6);
    }

    @Test
    public void settleWritesPerformanceRecord() {
        TaskService taskService = ctx.getBean(TaskService.class);
        PerformanceService performanceService = ctx.getBean(PerformanceService.class);
        // 任务 102 在种子数据中为「待审核」，审核通过应触发结算
        taskService.changeStatus(1, 102, "审核通过", 90.0, null, null);
        PerformanceRecord record = performanceService.recordOfTask(102);
        assertNotNull("审核通过后 performance_record 应有记录", record);
        assertNotNull("综合分应由 QLExpress 公式算出", record.getTotalScore());
        assertEquals(Integer.valueOf(2), record.getEmployeeId());
        System.out.println("[冒烟] 任务102结算五维：质量=" + record.getQualityScore()
                + " 效率=" + record.getEfficiencyScore() + " 业务=" + record.getBusinessScore()
                + " 合规=" + record.getComplianceScore() + " 成本=" + record.getCostScore()
                + " 综合=" + record.getTotalScore());
    }

    @Test
    public void restartDoesNotReseed() {
        ctx.close();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        TaskService taskService = ctx.getBean(TaskService.class);
        EmployeeService employeeService = ctx.getBean(EmployeeService.class);
        assertEquals("重启后任务数不应因重复灌种子而翻倍", 6, taskService.list(1, null, null).size());
        assertEquals("重启后员工数应仍为种子 5 人", 5, employeeService.list(1).size());
        assertNotNull("重启后 admin 仍可登录", ctx.getBean(UserService.class).login("admin", "123456"));
    }
}
