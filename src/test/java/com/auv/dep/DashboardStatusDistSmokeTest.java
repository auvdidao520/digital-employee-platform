package com.auv.dep;

import com.auv.dep.service.DashboardService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;

/**
 * 状态分布冒烟（Issue #288）：原生工单的「待核对」等契约五状态之外的状态必须出现在
 * 总览分布里，分布合计等于任务总量，且不得计入已完成。
 * 种子空间 1 共 6 张任务（已完成 2），本测试再加 1 张待核对。
 */
public class DashboardStatusDistSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
        db.update("INSERT INTO task (space_id, title, content, priority, status, creator_id) "
                + "VALUES (1, '原生待核对工单', '回归夹具', '中', '待核对', 1)");
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    public void statusDistCoversNativeStatusesAndSumsToTaskCount() {
        Map<String, Object> summary = ctx.getBean(DashboardService.class).summary(1);
        List<Map<String, Object>> dist = (List<Map<String, Object>>) summary.get("statusDist");

        int sum = 0;
        Integer pendingCheck = null;
        Integer finished = null;
        for (Map<String, Object> item : dist) {
            int count = (Integer) item.get("count");
            sum += count;
            if ("待核对".equals(item.get("status"))) {
                pendingCheck = count;
            }
            if ("已完成".equals(item.get("status"))) {
                finished = count;
            }
        }
        assertEquals("任务总量应含待核对工单", 7, summary.get("taskCount"));
        assertEquals("分布合计应等于任务总量", 7, sum);
        assertEquals("待核对须单独列出", Integer.valueOf(1), pendingCheck);
        assertEquals("待核对不得计入已完成", Integer.valueOf(2), finished);
    }
}
