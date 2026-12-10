package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaDispatchServiceImpl;
import com.auv.dep.service.vika.VikaException;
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

    /**
     * Issue #395：网关建会话成功但 chat 明确拒绝（422，未入队）时，工单不得记已接单、
     * 不得留在执行中占住员工（小研并发上限 1）的名额；应退回待派发释放名额，
     * 网关恢复后另一条工单可正常指派给同一员工并执行到待审核。
     */
    @Test
    public void definitiveChatRejectionReturnsTaskToPoolAndFreesSlot() throws Exception {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(db.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            AtomicInteger sessions = new AtomicInteger();
            AtomicInteger chatCalls = new AtomicInteger();
            installTestGateway(ctx, new VikaClient() {
                @Override public boolean health() { return true; }
                @Override public String createSession(String userId) {
                    return "reject-attempt-" + sessions.incrementAndGet();
                }
                @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                    if (chatCalls.incrementAndGet() == 1) {
                        throw new VikaException("Vika 接口 POST /bot/v1/chat 返回 HTTP 422：未入队", 422);
                    }
                    return result(sessionId, "恢复后执行结果");
                }
                @Override public VikaSessionDetail getSession(String sessionId) {
                    throw new AssertionError("明确拒绝后不应靠同步空会话回收");
                }
            });

            Task first = new Task();
            first.setTitle("被明确拒绝的工单");
            int firstId = tasks.create(first, 1).getId();
            Task assigned = tasks.assign(1, firstId, 5);
            assertEquals("明确拒绝后应退回待派发", "待派发", assigned.getStatus());
            assertNull("明确拒绝后应释放负责人名额", assigned.getAssigneeId());
            assertNull("明确拒绝后应解除会话绑定", assigned.getVikaSessionId());
            assertTrue("协作记录应说明明确拒绝并退回待派发",
                    tasks.detail(1, firstId).getSteps().stream()
                            .anyMatch(s -> s.getContent().contains("明确拒绝")
                                    && s.getContent().contains("待派发")));
            assertFalse("未入队不得记已接单",
                    tasks.detail(1, firstId).getSteps().stream()
                            .anyMatch(s -> s.getContent().contains("接单，开始执行")));

            // 网关恢复：同一员工（并发上限 1）可接另一条正常工单，证明名额已释放
            Task second = new Task();
            second.setTitle("网关恢复后的工单");
            int secondId = tasks.create(second, 1).getId();
            Task secondAssigned = tasks.assign(1, secondId, 5);
            assertEquals("待审核", secondAssigned.getStatus());
            assertEquals("恢复后执行结果", secondAssigned.getDeliverable());
            assertEquals(2, chatCalls.get());
        }
    }

    /**
     * Issue #395 对照：chat 结果未知（无明确拒绝，如超时/5xx）时不得盲目解绑重发，
     * 保持执行中与会话绑定等待同步回收，且同样不得先记已接单。
     */
    @Test
    public void unknownChatFailureKeepsBindingForSyncRecovery() throws Exception {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(db.getRoot())) {
            TaskService tasks = ctx.getBean(TaskService.class);
            installTestGateway(ctx, new VikaClient() {
                @Override public boolean health() { return true; }
                @Override public String createSession(String userId) { return "unknown-attempt-1"; }
                @Override public VikaChatResult chat(String sessionId, String userId, String message) {
                    throw new VikaException("Vika 接口 POST /bot/v1/chat 调用失败：Read timed out");
                }
                @Override public VikaSessionDetail getSession(String sessionId) {
                    throw new AssertionError("本用例不触发同步");
                }
            });

            Task task = new Task();
            task.setTitle("结果未知的工单");
            int id = tasks.create(task, 1).getId();
            Task assigned = tasks.assign(1, id, 5);
            assertEquals("执行中", assigned.getStatus());
            assertEquals(Integer.valueOf(5), assigned.getAssigneeId());
            assertEquals("unknown-attempt-1", assigned.getVikaSessionId());
            assertFalse("结果未知不得先记已接单",
                    tasks.detail(1, id).getSteps().stream()
                            .anyMatch(s -> s.getContent().contains("接单，开始执行")));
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
