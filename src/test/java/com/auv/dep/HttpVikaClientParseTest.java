package com.auv.dep;

import com.auv.dep.service.vika.HttpVikaClient;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaSessionDetail;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

/**
 * HttpVikaClient 响应解析单测（Issue #14）：输入 JSON 与 OVSA 真实响应同形
 * （字段出处：bot/vikingbot/channels/openapi_models.py 的 ChatResponse /
 * SessionDetailResponse），验证字段映射无误。
 * socket 传输层因本沙箱拦截 JVM 出站 TCP 无法在此实测，见 VikaAdapterSmokeTest 类注释。
 */
public class HttpVikaClientParseTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    public void parseChatResultMapsAllFields() throws Exception {
        String json = "{\"session_id\":\"s-9\",\"response_id\":\"r-9\""
                + ",\"message\":\"完成了\" "
                + ",\"events\":[{\"type\":\"tool_call\",\"data\":\"x\"},{\"type\":\"response\",\"data\":{}}]"
                + ",\"token_usage\":{\"total_tokens\":42}}";
        VikaChatResult result = HttpVikaClient.parseChatResult(mapper.readTree(json), "fallback");
        assertEquals("s-9", result.getSessionId());
        assertEquals("r-9", result.getResponseId());
        assertEquals("完成了", result.getMessage());
        assertEquals(2, result.getEvents().size());
        assertEquals("tool_call", result.getEvents().get(0).path("type").asText());
    }

    @Test
    public void parseChatResultFallbacks() throws Exception {
        VikaChatResult result = HttpVikaClient.parseChatResult(mapper.readTree("{}"), "fb-1");
        assertEquals("fb-1", result.getSessionId());
        assertNull(result.getResponseId());
        assertEquals("", result.getMessage());
        assertEquals(0, result.getEvents().size());
    }

    @Test
    public void parseSessionDetailAndLastAssistant() throws Exception {
        String json = "{\"session\":{\"id\":\"s-1\",\"message_count\":3},\"messages\":["
                + "{\"role\":\"user\",\"content\":\"干活\"},"
                + "{\"role\":\"assistant\",\"content\":\"第一稿\"},"
                + "{\"role\":\"assistant\",\"content\":\"终稿\"}],\"estimated_tokens\":10}";
        VikaSessionDetail detail = HttpVikaClient.parseSessionDetail(mapper.readTree(json), "fb");
        assertEquals("s-1", detail.getSessionId());
        assertEquals(3, detail.getMessages().size());
        assertEquals("终稿", detail.lastAssistantContent());
    }
}
