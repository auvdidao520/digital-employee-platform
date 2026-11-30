package com.auv.dep;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.HttpVikaClient;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaDispatchServiceImpl;
import com.auv.dep.service.vika.VikaProperties;
import com.auv.dep.service.vika.VikaSessionDetail;
import com.auv.dep.service.vika.VikaSyncService;
import com.auv.dep.service.vika.VikaSyncServiceImpl;
import com.auv.dep.vo.DispatchResultVO;
import com.auv.dep.vo.TaskDetailVO;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.io.File;
import java.lang.reflect.Field;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * Vika 接入冒烟测试（Issue #14）：在真实 Spring + MyBatis + SQLite 链路上验证全链路——
 *   种子员工小研已绑定 vika-xiaoyan → 派单任务 106 → 适配层下发（fake client 记录调用）
 *   → 执行事件与回复回流落库（task_step 来源=Vika 同步、留言、产出物）→ 任务推到待审核
 *   → 手动同步幂等跳过 → 审核通过后绩效结算出分（绩效引擎未改，走既有路径）。
 * 另验证未绑定员工的任务完全不受影响。
 *
 * 为什么用 fake client 而不是本地 stub HTTP 服务：本沙箱的网络层拦截 JVM 出站 TCP
 * （含 loopback，HttpURLConnection 会被劫持并返回无效响应，实测确认），socket 级 stub
 * 在此环境无法工作。因此分两层验证：
 *   1. 本测试以接口级 fake 替换 VikaClient，其返回值由与 OVSA 真实响应同形的 JSON
 *      经 HttpVikaClient 的解析方法构造（JSON 形状见 HttpVikaClientParseTest）；
 *   2. HttpVikaClient 的请求构造/响应解析由 HttpVikaClientParseTest 单测覆盖。
 * 未覆盖的只有 HttpURLConnection 的 socket 传输本身，需在用户本地按 README 真连验证。
 *
 * 配置覆盖说明：spring 的 property-placeholder 为本地文件优先，系统属性盖不住 vika.properties，
 * 故测试在上下文启动后直接改 VikaProperties 单例字段（仅测试内生效）。
 *
 * 注意：与 SqliteSmokeTest 一样会删除并重建项目根目录下 data/dep.db（本地开发库）。
 */
public class VikaAdapterSmokeTest {

    private static final String SESSION_ID = "stub-session-1";
    private static final String REPLY = "已完成新人开发环境搭建指南初稿，共整理 28 条搭建步骤与排障问答并标注出处。";
    /** 与 OVSA ChatResponse 同形的响应 JSON（字段出处：openapi_models.py） */
    private static final String CHAT_JSON =
            "{\"session_id\":\"" + SESSION_ID + "\",\"response_id\":\"resp-1\""
            + ",\"message\":\"" + REPLY + "\""
            + ",\"events\":["
            + "{\"type\":\"tool_call\",\"data\":\"search_docs：环境搭建\",\"timestamp\":\"2026-11-30T20:00:10\"},"
            + "{\"type\":\"tool_result\",\"data\":\"命中 28 条搭建步骤\",\"timestamp\":\"2026-11-30T20:00:20\"},"
            + "{\"type\":\"iteration\",\"data\":\"第 1 轮\",\"timestamp\":\"2026-11-30T20:00:30\"},"
            + "{\"type\":\"response\",\"data\":{\"content\":\"" + REPLY + "\",\"response_id\":\"resp-1\"}"
            + ",\"timestamp\":\"2026-11-30T20:00:40\"}]"
            + ",\"token_usage\":{\"prompt_tokens\":100,\"completion_tokens\":50,\"total_tokens\":150}}";

    private static ClassPathXmlApplicationContext ctx;
    private static FakeVikaClient fake;

    /** 接口级 fake：行为与 VikingBot Gateway 一致（建会话→chat 同步返回→会话详情含回复） */
    static class FakeVikaClient implements VikaClient {
        final AtomicInteger chatCalls = new AtomicInteger();
        final AtomicBoolean chatDone = new AtomicBoolean(false);
        final AtomicReference<String> lastUserId = new AtomicReference<>();
        final AtomicReference<String> lastMessage = new AtomicReference<>();
        private final ObjectMapper mapper = new ObjectMapper();

        @Override
        public boolean health() {
            return true;
        }

        @Override
        public String createSession(String userId) {
            lastUserId.set(userId);
            return SESSION_ID;
        }

        @Override
        public VikaChatResult chat(String sessionId, String userId, String message) {
            chatCalls.incrementAndGet();
            lastUserId.set(userId);
            lastMessage.set(message);
            chatDone.set(true);
            try {
                return HttpVikaClient.parseChatResult(mapper.readTree(CHAT_JSON), sessionId);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        @Override
        public VikaSessionDetail getSession(String sessionId) {
            // chat 完成前会话里只有用户消息（与真实网关一致），完成后才有 assistant 回复
            String messages = chatDone.get()
                    ? "[{\"role\":\"user\",\"content\":\"任务下发\"},"
                      + "{\"role\":\"assistant\",\"content\":\"" + REPLY + "\"}]"
                    : "[{\"role\":\"user\",\"content\":\"任务下发\"}]";
            String json = "{\"session\":{\"id\":\"" + SESSION_ID + "\"},\"messages\":" + messages
                    + ",\"estimated_tokens\":120}";
            try {
                return HttpVikaClient.parseSessionDetail(mapper.readTree(json), sessionId);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }
    }

    @BeforeClass
    public static void startContext() throws Exception {
        deleteDbFiles();
        ctx = new ClassPathXmlApplicationContext("spring.xml");
        VikaProperties props = ctx.getBean(VikaProperties.class);
        setField(props, "enabled", true);
        setField(props, "apiKey", "test-gateway-token");
        fake = new FakeVikaClient();
        setField(ctx.getBean(VikaDispatchServiceImpl.class), "vikaClient", fake);
        setField(ctx.getBean(VikaSyncServiceImpl.class), "vikaClient", fake);
    }

    @AfterClass
    public static void stopAll() {
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    public void boundEmployeeFullChain() {
        EmployeeService employeeService = ctx.getBean(EmployeeService.class);
        TaskService taskService = ctx.getBean(TaskService.class);
        PerformanceService performanceService = ctx.getBean(PerformanceService.class);
        VikaSyncService vikaSyncService = ctx.getBean(VikaSyncService.class);

        // 1. 种子员工小研已绑定 Vika 实例
        DigitalEmployee xiaoyan = employeeService.get(5);
        assertEquals("vika-xiaoyan", xiaoyan.getVikaInstance());

        // 2. 派单任务 106（所需技能「文档编写」，Router 应派给小研）并触发 Vika 下发
        DispatchResultVO dispatch = taskService.dispatch(106);
        assertEquals(Integer.valueOf(5), dispatch.getEmployeeId());

        // 3. fake 收到下发：以绑定实例为 user_id，任务全文在 message 里
        assertEquals("chat 应被调用一次", 1, fake.chatCalls.get());
        assertEquals("vika-xiaoyan", fake.lastUserId.get());
        assertTrue("下发内容应含任务标题", fake.lastMessage.get().contains("新人开发环境搭建指南"));
        // Issue #24：下发文本应带该智能体的执行上下文快照（系统提示词 + 工具约束）
        assertTrue("下发内容应含执行上下文标记", fake.lastMessage.get().contains("【智能体执行上下文】"));
        assertTrue("下发内容应含小研的系统提示词", fake.lastMessage.get().contains("你是技术文档数字员工小研"));
        assertTrue("下发内容应含工具约束", fake.lastMessage.get().contains("代码检索"));

        // 4. 回流落库：状态推到待审核、会话 ID 已存、Vika 来源步骤齐全
        TaskDetailVO detail = taskService.detail(106);
        assertEquals("待审核", detail.getTask().getStatus());
        assertEquals(SESSION_ID, detail.getTask().getVikaSessionId());
        int vikaSteps = 0;
        boolean hasToolCall = false;
        for (TaskStep step : detail.getSteps()) {
            if (VikaSyncService.SOURCE_VIKA.equals(step.getSource())) {
                vikaSteps++;
                if (step.getContent().contains("工具调用")) {
                    hasToolCall = true;
                }
            }
        }
        System.out.println("[冒烟] 任务106 Vika 来源步骤数=" + vikaSteps);
        assertTrue("Vika 来源步骤应含接单/工具调用/工具结果/轮次/完成/对齐，实际 " + vikaSteps, vikaSteps >= 5);
        assertTrue("应有工具调用步骤落库", hasToolCall);

        // 5. 回复同时落留言（作者=小研）与产出物
        boolean hasReplyComment = false;
        for (TaskComment c : detail.getComments()) {
            if ("小研".equals(c.getAuthorName()) && c.getContent().contains("28 条")) {
                hasReplyComment = true;
            }
        }
        assertTrue("Vika 回复应以员工名义落留言", hasReplyComment);
        assertTrue("产出物应由 Vika 回复填充",
                detail.getTask().getDeliverable() != null
                        && detail.getTask().getDeliverable().contains("28 条"));

        // 6. 手动同步幂等：已不在执行阶段，应跳过且不重复落库
        int stepsBefore = detail.getSteps().size();
        String syncMsg = vikaSyncService.syncTask(106);
        assertTrue("同步应说明无需同步，实际：" + syncMsg, syncMsg.contains("无需同步"));
        assertEquals(stepsBefore, taskService.detail(106).getSteps().size());

        // 7. 审核通过 → 绩效结算走既有路径出分（绩效引擎未改）
        taskService.changeStatus(106, "审核通过", 90.0, null, null);
        PerformanceRecord record = performanceService.recordOfTask(106);
        assertNotNull("审核通过后应有绩效记录", record);
        assertEquals(Integer.valueOf(5), record.getEmployeeId());
        assertNotNull("综合分应算出", record.getTotalScore());
        System.out.println("[冒烟] 任务106 结算综合分=" + record.getTotalScore());
    }

    @Test
    public void unboundEmployeeUnaffected() {
        TaskService taskService = ctx.getBean(TaskService.class);
        // 任务 101 负责人小惟未绑定 Vika：无会话、无 Vika 来源步骤
        TaskDetailVO detail = taskService.detail(101);
        assertNull(detail.getTask().getVikaSessionId());
        for (TaskStep step : detail.getSteps()) {
            assertTrue("未绑定任务不应有 Vika 来源步骤",
                    !VikaSyncService.SOURCE_VIKA.equals(step.getSource()));
        }
    }

    private static void setField(Object target, String name, Object value) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(target, value);
    }

    private static void deleteDbFiles() {
        String[] suffixes = {"", "-journal", "-wal", "-shm"};
        for (String s : suffixes) {
            File f = new File("data/dep.db" + s);
            if (f.exists() && !f.delete()) {
                throw new IllegalStateException("无法删除旧数据文件：" + f);
            }
        }
    }
}
