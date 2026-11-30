package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 执行步骤写入校验回归（Issue #65）：
 * - 对不存在的任务 ID 追加步骤 → 明确业务错误（IllegalArgumentException）且不落库；
 * - 合法任务的创建留痕与追加步骤不受影响。
 */
public class AddStepValidationSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static TaskService taskService;
    private static TaskStepMapper taskStepMapper;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        taskService = ctx.getBean(TaskService.class);
        taskStepMapper = ctx.getBean(TaskStepMapper.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    public void addStepToMissingTaskRejectedAndNotPersisted() {
        int missingId = 999999;
        assertEquals(0, taskStepMapper.countByTaskId(missingId));
        try {
            taskService.addStep(1, missingId, "不应落库的孤儿步骤");
            fail("对不存在的任务追加步骤应抛出业务错误");
        } catch (IllegalArgumentException e) {
            assertTrue("错误信息应明确指向任务不存在：" + e.getMessage(),
                    e.getMessage() != null && e.getMessage().contains("任务不存在"));
        }
        assertEquals("被拒绝的写入不得产生 task_step 记录", 0, taskStepMapper.countByTaskId(missingId));
    }

    @Test
    public void addStepToRealTaskStillWorks() {
        Task t = new Task();
        t.setTitle("步骤校验-合法任务");
        t.setContent("回归：合法留痕不受影响");
        t.setPriority("中");
        Task created = taskService.create(t, 1);
        int before = taskStepMapper.countByTaskId(created.getId());
        assertTrue("任务创建应产生初始留痕", before >= 1);
        taskService.addStep(1, created.getId(), "合法追加步骤");
        assertEquals(before + 1, taskStepMapper.countByTaskId(created.getId()));
    }
}
