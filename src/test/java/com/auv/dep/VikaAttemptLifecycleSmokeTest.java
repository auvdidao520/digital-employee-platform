package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaDispatchServiceImpl;
import com.auv.dep.service.vika.VikaProperties;
import com.auv.dep.service.vika.VikaSessionDetail;
import com.auv.dep.service.vika.VikaSyncService;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.lang.reflect.Field;
import java.util.concurrent.atomic.AtomicInteger;

import javax.sql.DataSource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertFalse;

public class VikaAttemptLifecycleSmokeTest {
    @Rule public final TemporaryFolder db = TemporaryFolder.builder().assureDeletion().build();

    @Test
    public void transferredOrderDoesNotAcceptOldWorkersResult() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(db.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            int id = startAttempt(ctx, tasks);
            tasks.changeStatus(1, id, "转交", null, null, 3);
            oldReply(ctx, id);
            Task current = tasks.detail(1, id).getTask();
            assertEquals(Integer.valueOf(3), current.getAssigneeId());
            assertEquals("待接单", current.getStatus());
            assertNull(current.getVikaSessionId());
            assertNull(current.getDeliverable());
        }
    }

    @Test
    public void rejectedOrderDoesNotGetSubmittedAgainByTheSameOldResult() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(db.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            int id = startAttempt(ctx, tasks);
            oldReply(ctx, id);
            assertEquals("待审核", tasks.detail(1, id).getTask().getStatus());
            tasks.changeStatus(1, id, "打回", null, null, null);
            oldReply(ctx, id);
            Task current = tasks.detail(1, id).getTask();
            assertEquals("执行中", current.getStatus());
            assertNull(current.getVikaSessionId());
        }
    }

    @Test
    public void boundWorkerGetsAFreshSessionForTransferAndForRework() throws Exception {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(db.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            int id = startAttempt(ctx, tasks);
            AtomicInteger sessions = new AtomicInteger();
            installTestGateway(ctx, new VikaClient() {
                @Override public boolean health() { return true; }

                @Override public String createSession(String userId) {
                    assertFalse(TransactionSynchronizationManager.isActualTransactionActive());
                    assertEquals("vika-xiaoyan", userId);
                    Task persisted = tasks.detail(1, id).getTask();
                    assertEquals(Integer.valueOf(5), persisted.getAssigneeId());
                    assertNull(persisted.getVikaSessionId());
                    return "attempt-" + sessions.incrementAndGet();
                }

                @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                    assertTrue(message.contains("执行分代验证"));
                    oldReply(ctx, id);
                    return result(sessionId, "本轮结果：" + sessionId);
                }

                @Override public VikaSessionDetail getSession(String sessionId) {
                    throw new AssertionError("同步回包不需要回读");
                }
            });
            Task transferred = tasks.changeStatus(1, id, "转交", null, null, 5);
            assertEquals("attempt-1", transferred.getVikaSessionId());
            assertEquals("本轮结果：attempt-1", transferred.getDeliverable());
            assertEquals("待审核", transferred.getStatus());

            Task retried = tasks.changeStatus(1, id, "打回", null, null, null);
            assertEquals("attempt-2", retried.getVikaSessionId());
            assertEquals("本轮结果：attempt-2", retried.getDeliverable());
            assertEquals("待审核", retried.getStatus());
            assertEquals(2, sessions.get());
            assertTrue(tasks.detail(1, id).getComments().stream()
                    .anyMatch(c -> "上一轮产出".equals(c.getAuthorName())
                            && "本轮结果：attempt-1".equals(c.getContent())));
        }
    }

    private void installTestGateway(ClassPathXmlApplicationContext ctx, VikaClient gateway) throws Exception {
        set(ctx.getBean(VikaDispatchServiceImpl.class), "vikaClient", gateway);
        set(ctx.getBean(VikaProperties.class), "enabled", true);
    }

    private void set(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private int startAttempt(ClassPathXmlApplicationContext ctx, TaskService tasks) {
        Task t = new Task();
        t.setTitle("执行分代验证");
        int id = tasks.create(t, 1).getId();
        JdbcTemplate sql = new JdbcTemplate(ctx.getBean(DataSource.class));
        sql.update("UPDATE task SET status='执行中', assignee_id=1, vika_session_id='previous-attempt' WHERE id=?", id);
        return id;
    }

    private void oldReply(ClassPathXmlApplicationContext ctx, int id) {
        ctx.getBean(VikaSyncService.class).ingestChatResult(id, result("previous-attempt", "上一轮的验证回执"));
    }

    private VikaChatResult result(String session, String reply) {
        VikaChatResult r = new VikaChatResult();
        r.setSessionId(session);
        r.setMessage(reply);
        return r;
    }
}
