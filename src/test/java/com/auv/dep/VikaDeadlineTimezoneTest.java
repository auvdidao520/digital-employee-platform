package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaDispatchServiceImpl;
import com.auv.dep.service.vika.VikaProperties;
import com.auv.dep.service.vika.VikaSessionDetail;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.lang.reflect.Field;
import java.time.Instant;
import java.util.Date;
import java.util.TimeZone;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Issue #420 回归：已保存工单的截止时刻在库中为 UTC（2026-12-11T01:30:00Z，
 * 即北京时间 09:30），发给 Vika 的任务正文必须统一写北京时间并标注时区，
 * 不得随 JVM 默认时区漂移。旧实现用无时区的 SimpleDateFormat，UTC 部署
 * 会把 09:30 写成 01:30 且无任何时区标注。
 * 本用例在宿主 TZ=UTC 与 TZ=Asia/Shanghai 下都应通过（用例内逐个切换默认时区）。
 */
public class VikaDeadlineTimezoneTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static TimeZone originalTimeZone;
    private static final AtomicReference<String> lastMessage = new AtomicReference<>();
    private static final AtomicInteger sessionSeq = new AtomicInteger();

    /** 接口级 fake：只捕获下发正文，chat 直接返回完成结果 */
    static class CapturingVikaClient implements VikaClient {
        @Override
        public boolean health() {
            return true;
        }

        @Override
        public String createSession(String userId) {
            return "deadline-tz-session-" + sessionSeq.incrementAndGet();
        }

        @Override
        public VikaChatResult chat(String sessionId, String userId, String message) {
            lastMessage.set(message);
            VikaChatResult result = new VikaChatResult();
            result.setSessionId(sessionId);
            result.setMessage("已完成");
            return result;
        }

        @Override
        public VikaSessionDetail getSession(String sessionId) {
            throw new UnsupportedOperationException("本用例不走会话同步");
        }
    }

    @BeforeClass
    public static void startContext() throws Exception {
        originalTimeZone = TimeZone.getDefault();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        VikaProperties props = ctx.getBean(VikaProperties.class);
        setField(props, "apiKey", "test-gateway-token");
        setField(ctx.getBean(VikaDispatchServiceImpl.class), "vikaClient", new CapturingVikaClient());
        setField(props, "enabled", true);
    }

    @AfterClass
    public static void stopAll() {
        TimeZone.setDefault(originalTimeZone);
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    public void deadlineSentToVikaIsBeijingTimeWithZoneLabel() {
        TaskMapper taskMapper = ctx.getBean(TaskMapper.class);
        VikaDispatchServiceImpl dispatch = ctx.getBean(VikaDispatchServiceImpl.class);
        try {
            for (String zone : new String[]{"UTC", "Asia/Shanghai", "America/New_York"}) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                Task task = new Task();
                task.setSpaceId(1);
                task.setTitle("截止时区回归工单-" + zone);
                task.setContent("Issue #420 回归");
                task.setPriority("中");
                task.setStatus("待接单");
                task.setCreatorId(1);
                task.setAssigneeId(5); // 种子员工小研已绑定 vika-xiaoyan
                task.setRequiredSkill("文档编写");
                // 库内 UTC 时刻 2026-12-11T01:30:00Z = 北京时间 2026-12-11 09:30
                task.setDeadline(Date.from(Instant.parse("2026-12-11T01:30:00Z")));
                taskMapper.insert(task);

                // 从库里读回再派单，走已保存截止时间的真实路径
                Task saved = taskMapper.findById(task.getId());
                assertEquals("截止时刻入库/读回应保持同一时刻",
                        Instant.parse("2026-12-11T01:30:00Z"), saved.getDeadline().toInstant());

                lastMessage.set(null);
                dispatch.tryDispatchAttempt(saved);
                String message = lastMessage.get();
                assertTrue(zone + " 下应已下发给 Vika", message != null);
                assertTrue(zone + " 下正文应含带时区标注的北京时间截止时间，实际：" + message,
                        message.contains("截止时间：2026-12-11 09:30（北京时间）"));
                assertFalse(zone + " 下正文不应出现 UTC 墙钟 01:30，实际：" + message,
                        message.contains("2026-12-11 01:30"));
            }
        } finally {
            TimeZone.setDefault(originalTimeZone);
        }
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }
}
