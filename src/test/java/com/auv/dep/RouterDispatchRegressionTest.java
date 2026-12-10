package com.auv.dep;

import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.RouterService;
import com.auv.dep.service.TaskService;
import com.auv.dep.vo.DispatchResultVO;
import org.junit.Before;
import org.junit.After;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.util.List;
import static org.junit.Assert.*;

public class RouterDispatchRegressionTest {
    @Rule public TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();
    private ClassPathXmlApplicationContext ctx;
    private JdbcTemplate db;
    private RouterService router;
    private TaskService tasks;
    private Integer a, b;

    @Before public void fixture() {
        ctx = SmokeTestContext.open(database.getRoot());
        db = new JdbcTemplate(ctx.getBean(DataSource.class));
        router = ctx.getBean(RouterService.class);
        tasks = ctx.getBean(TaskService.class);
        List<Integer> ids = db.queryForList("SELECT id FROM digital_employee WHERE space_id=1 ORDER BY id LIMIT 2", Integer.class);
        a = ids.get(0);
        b = ids.get(1);
        db.update("UPDATE digital_employee SET status='停用' WHERE space_id=1");
        db.update("UPDATE task SET status='已完成' WHERE space_id=1");
        db.update("UPDATE digital_employee SET status='空闲', skills='性能测试', avg_score=99 WHERE id=?", a);
        db.update("UPDATE digital_employee SET status='空闲', skills='  测试 , 报告 ', avg_score=80 WHERE id=?", b);
    }
    @After public void close() { if (ctx != null) ctx.close(); }

    private Task pending(String skill) {
        Task task = new Task();
        task.setTitle("派单审查回归");
        task.setRequiredSkill(skill);
        return tasks.create(task, 1);
    }

    @Test public void exactSkillBeatsTheSubstringEvenWithLowerPerformance() {
        DispatchResultVO result = router.dispatch(pending("测试"));
        assertEquals(b, result.getEmployeeId());
        assertTrue(result.getReason().contains("技能匹配「测试」"));
    }

    @Test public void whitespaceIsNormalizedButAnUnrequestedSkillEarnsNoPoints() {
        DispatchResultVO exact = router.dispatch(pending("  测试 "));
        assertEquals(b, exact.getEmployeeId());
        DispatchResultVO noPreference = router.dispatch(pending(""));
        assertFalse(noPreference.getReason().contains("技能匹配"));
        assertTrue(noPreference.getRouterScore() <= 50);
    }

    @Test public void anOldDispatchSnapshotCannotReplaceAnAlreadyAssignedTask() {
        Task pending = pending("测试");
        DispatchResultVO first = router.dispatch(pending);
        int steps = db.queryForObject("SELECT count(*) FROM task_step WHERE task_id=?", Integer.class, pending.getId());
        TaskStateException refused = assertThrows(TaskStateException.class, () -> router.dispatch(pending));
        assertTrue(refused.getMessage().contains("待派发"));
        assertEquals(first.getEmployeeId(), ctx.getBean(TaskMapper.class).findById(pending.getId()).getAssigneeId());
        assertEquals(steps, db.queryForObject("SELECT count(*) FROM task_step WHERE task_id=?", Integer.class, pending.getId()).intValue());
    }

    @Test public void anOldManualSnapshotCannotOverwriteAnAutomaticAssignment() {
        Task pending = pending("测试");
        DispatchResultVO first = router.dispatch(pending);
        int steps = db.queryForObject("SELECT count(*) FROM task_step WHERE task_id=?", Integer.class, pending.getId());
        DigitalEmployee another = ctx.getBean(DigitalEmployeeMapper.class).findById(
                first.getEmployeeId().equals(a) ? b : a);
        assertThrows(TaskStateException.class, () -> ctx.getBean(AgentService.class).assignAtomically(pending, another));
        assertEquals(first.getEmployeeId(), ctx.getBean(TaskMapper.class).findById(pending.getId()).getAssigneeId());
        assertEquals(steps, db.queryForObject("SELECT count(*) FROM task_step WHERE task_id=?", Integer.class, pending.getId()).intValue());
    }

    @Test public void noCandidateIsARecognizedBusinessError() {
        db.update("UPDATE digital_employee SET status='停用' WHERE space_id=1");
        Task task = pending("测试");
        TaskStateException refused = assertThrows(TaskStateException.class, () -> router.dispatch(task));
        assertTrue(refused.getMessage().contains("没有可派单"));
        assertEquals("待派发", ctx.getBean(TaskMapper.class).findById(task.getId()).getStatus());
    }
}
