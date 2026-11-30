package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * 派生统计保护冒烟（Issue #50）：avg_score / total_tasks 只允许结算后的 refreshStats 写入——
 * （PR #67 合并适配：服务签名已按 Issue #64 带 spaceId，本测试在种子空间 1 内调用，断言不变）
 * 1. 经服务层 update 伪造两字段，落库值不变；
 * 2. 经 create 伪造两字段，新员工仍从 0 起算；
 * 3. 正常结算后 refreshStats 仍正确刷新（完成数 +1、均分按绩效记录重算）。
 */
public class EmployeeStatsGuardSmokeTest {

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

    private EmployeeService employees() {
        return ctx.getBean(EmployeeService.class);
    }

    @Test
    public void forgedStatsViaUpdateDoNotPersist() {
        DigitalEmployee before = employees().get(1, 2);
        assertNotNull(before);
        DigitalEmployee forged = new DigitalEmployee();
        forged.setId(2);
        forged.setAvgScore(1.0);
        forged.setTotalTasks(9999);
        assertTrue(employees().update(1, forged));
        DigitalEmployee after = employees().get(1, 2);
        assertEquals("avgScore 不应被接口改写", before.getAvgScore(), after.getAvgScore());
        assertEquals("totalTasks 不应被接口改写", before.getTotalTasks(), after.getTotalTasks());
    }

    @Test
    public void forgedStatsViaCreateIgnored() {
        DigitalEmployee e = new DigitalEmployee();
        e.setName("统计伪造测试员工");
        e.setRoleType("代码实现");
        e.setSkills("功能开发");
        e.setAvgScore(100.0);
        e.setTotalTasks(555);
        DigitalEmployee created = employees().create(1, e);
        DigitalEmployee stored = employees().get(1, created.getId());
        assertEquals(Integer.valueOf(0), stored.getTotalTasks());
        assertEquals(Double.valueOf(0.0), stored.getAvgScore());
    }

    @Test
    public void refreshStatsStillWorksAfterSettle() {
        // 任务 102 在种子中为「待审核」（负责人为员工 2），审核通过触发结算 + refreshStats。
        // 注意种子 total_tasks 是静态展示值，与真实已完成数并不一致——refreshStats 的口径是
        // 按 task 表实时重算，因此期望值直接数任务表，不用种子静态值做基准。
        ctx.getBean(TaskService.class).changeStatus(1, 102, "审核通过", 90.0, null, null);
        PerformanceRecord record = ctx.getBean(PerformanceService.class).recordOfTask(102);
        assertNotNull(record);
        long completed = ctx.getBean(TaskService.class).list(1, null, null).stream()
                .filter(t -> Integer.valueOf(2).equals(t.getAssigneeId()) && "已完成".equals(t.getStatus()))
                .count();
        DigitalEmployee after = employees().get(1, 2);
        assertEquals("结算后完成数应按已完成任务重算",
                Integer.valueOf((int) completed), after.getTotalTasks());
        // 均分应等于该员工全部绩效记录综合分的平均（refreshStats 的 SQL 口径，保留一位小数）
        java.util.List<PerformanceRecord> records =
                ctx.getBean(com.auv.dep.mapper.PerformanceRecordMapper.class).findByEmployeeId(2);
        double expected = Math.round(records.stream()
                .mapToDouble(PerformanceRecord::getTotalScore).average().orElse(0) * 10) / 10.0;
        assertEquals("结算后均分应按绩效记录重算", expected, after.getAvgScore(), 0.001);
    }
}
