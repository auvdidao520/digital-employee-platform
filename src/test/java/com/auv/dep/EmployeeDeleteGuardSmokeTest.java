package com.auv.dep;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.vo.RankingVO;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 删除员工守卫冒烟（Issue #51）：
 * 1. 有进行中任务的员工（种子员工 1 有执行中任务 101）删除被拒且原因明确，员工仍在；
 * 2. 无进行中任务的员工（种子员工 3 仅有已完成任务 103）可删除；
 * 3. 删除后其绩效记录仍可查且已盖戳归档姓名/岗位，排行榜仍以归档身份保留该员工历史；
 * 4. 删除后 agent_task_context 无该员工快照行（无孤儿）。
 */
public class EmployeeDeleteGuardSmokeTest {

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
    public void deleteWithActiveTasksRejected() {
        try {
            employees().delete(1);
            fail("有进行中任务的员工应被拒绝删除");
        } catch (IllegalStateException e) {
            assertTrue("拒绝原因应明确指出进行中任务，实际：" + e.getMessage(),
                    e.getMessage().contains("进行中任务"));
        }
        assertNotNull("被拒后员工应仍在", employees().get(1));
    }

    @Test
    public void deleteWithoutActiveTasksArchivesHistoryAndCleansSnapshots() {
        String name = employees().get(3).getName();
        String role = employees().get(3).getRoleType();
        AgentTaskContextMapper contextMapper = ctx.getBean(AgentTaskContextMapper.class);
        assertTrue("种子员工 3 应有执行快照", contextMapper.countByEmployeeId(3) > 0);
        PerformanceRecordMapper recordMapper = ctx.getBean(PerformanceRecordMapper.class);
        int recordsBefore = recordMapper.findByEmployeeId(3).size();
        assertTrue("种子员工 3 应有绩效记录", recordsBefore > 0);

        assertTrue(employees().delete(3));
        assertNull("员工应已删除", employees().get(3));

        List<PerformanceRecord> records = recordMapper.findByEmployeeId(3);
        assertEquals("绩效记录应完整保留（归档）", recordsBefore, records.size());
        for (PerformanceRecord r : records) {
            assertEquals("记录应盖戳归档姓名", name, r.getEmployeeName());
            assertEquals("记录应盖戳归档岗位", role, r.getEmployeeRole());
        }
        boolean inRanking = ctx.getBean(PerformanceService.class).ranking().stream()
                .anyMatch(v -> Integer.valueOf(3).equals(v.getEmployeeId()) && name.equals(v.getEmployeeName()));
        assertTrue("排行榜应以归档身份保留已删除员工的历史", inRanking);
        assertEquals("快照不应留孤儿行", 0, contextMapper.countByEmployeeId(3));
    }

    @Test
    public void deleteNonexistentReturnsFalse() {
        assertEquals(false, employees().delete(99999));
    }
}
