package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.service.DashboardService;
import com.auv.dep.service.EmployeeService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

/**
 * 平均绩效分冒烟（Issue #287）：从未被评分的新员工初始 avg_score=0 不是真实绩效，
 * 不得拉低总览平均分；无任何已评估员工时 avgScore 为 null（前端显示「暂无」）。
 * 种子空间 1 五名员工均有绩效记录，均分 (88+87+92+87+84)/5 = 87.6。
 */
public class DashboardAvgScoreSmokeTest {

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
    public void unratedNewEmployeeDoesNotDragAverage() {
        DashboardService dashboard = ctx.getBean(DashboardService.class);
        assertEquals(87.6, (Double) dashboard.summary(1).get("avgScore"), 0.001);

        DigitalEmployee rookie = new DigitalEmployee();
        rookie.setName("从未评分的新员工");
        rookie.setRoleType("代码实现");
        rookie.setSkills("功能开发");
        ctx.getBean(EmployeeService.class).create(1, rookie);

        assertEquals("新增未评分员工后平均分不应变化",
                87.6, (Double) dashboard.summary(1).get("avgScore"), 0.001);
    }

    @Test
    public void spaceWithoutAnyRatedEmployeeHasNullAverage() {
        DashboardService dashboard = ctx.getBean(DashboardService.class);
        assertNull("无已评估员工时 avgScore 应为 null 而非 0", dashboard.summary(999).get("avgScore"));
    }
}
