package com.auv.dep.service.vika;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * VikaClient 的 HTTP 实现。
 *
 * 选型说明：项目运行于 Java 8，无 java.net.http；用 JDK 自带的 HttpURLConnection
 * 即可完成少量 JSON 调用，不新增依赖；JSON 解析复用项目已有的 Jackson。
 * 鉴权：配置了 vika.api-key 时以 X-Gateway-Token 请求头发送
 * （与 OVSA 的 bot.gateway.token 对应，出处：openapi.py 的 _verify_gateway_request）。
 */
@Component
public class HttpVikaClient implements VikaClient {

    private static final Logger log = LoggerFactory.getLogger(HttpVikaClient.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();
    /** 健康检查/建会话/拉记录的超时（毫秒） */
    private static final int QUICK_TIMEOUT_MS = 10_000;

    @Autowired
    private VikaProperties props;

    @Override
    public boolean health() {
        try {
            JsonNode node = request("GET", "/bot/v1/health", null, QUICK_TIMEOUT_MS);
            return node != null && "healthy".equals(node.path("status").asText());
        } catch (Exception e) {
            log.warn("Vika 网关健康检查失败：{}", e.getMessage());
            return false;
        }
    }

    @Override
    public String createSession(String userId) {
        ObjectNode body = MAPPER.createObjectNode();
        body.put("user_id", userId);
        JsonNode node = request("POST", "/bot/v1/sessions", body, QUICK_TIMEOUT_MS);
        String sessionId = node.path("session_id").asText(null);
        if (sessionId == null || sessionId.isEmpty()) {
            throw new VikaException("Vika 建会话响应缺少 session_id：" + node);
        }
        return sessionId;
    }

    @Override
    public VikaChatResult chat(String sessionId, String userId, String message) {
        ObjectNode body = MAPPER.createObjectNode();
        body.put("message", message);
        body.put("session_id", sessionId);
        body.put("user_id", userId);
        body.put("stream", false);
        JsonNode node = request("POST", "/bot/v1/chat", body,
                props.getChatTimeoutSeconds() * 1000);
        return parseChatResult(node, sessionId);
    }

    @Override
    public VikaSessionDetail getSession(String sessionId) {
        JsonNode node = request("GET", "/bot/v1/sessions/" + sessionId, null, QUICK_TIMEOUT_MS);
        return parseSessionDetail(node, sessionId);
    }

    /** ChatResponse JSON → VikaChatResult（独立成静态方法，便于以真实响应同形 JSON 做解析单测） */
    public static VikaChatResult parseChatResult(JsonNode node, String fallbackSessionId) {
        VikaChatResult result = new VikaChatResult();
        result.setSessionId(node.path("session_id").asText(fallbackSessionId));
        result.setResponseId(node.path("response_id").asText(null));
        result.setMessage(node.path("message").asText(""));
        List<JsonNode> events = new ArrayList<>();
        JsonNode eventsNode = node.path("events");
        if (eventsNode.isArray()) {
            for (JsonNode e : eventsNode) {
                events.add(e);
            }
        }
        result.setEvents(events);
        return result;
    }

    /** SessionDetailResponse JSON → VikaSessionDetail（同上） */
    public static VikaSessionDetail parseSessionDetail(JsonNode node, String fallbackSessionId) {
        VikaSessionDetail detail = new VikaSessionDetail();
        detail.setSessionId(node.path("session").path("id").asText(fallbackSessionId));
        List<VikaSessionDetail.Message> messages = new ArrayList<>();
        JsonNode msgs = node.path("messages");
        if (msgs.isArray()) {
            for (JsonNode m : msgs) {
                VikaSessionDetail.Message msg = new VikaSessionDetail.Message();
                msg.setRole(m.path("role").asText(""));
                msg.setContent(m.path("content").asText(""));
                messages.add(msg);
            }
        }
        detail.setMessages(messages);
        return detail;
    }

    /**
     * 发一次 JSON 请求并解析响应。非 2xx、网络异常、解析失败统一抛 VikaException。
     * @param readTimeoutMs 读超时；连接超时固定 5 秒
     */
    private JsonNode request(String method, String path, ObjectNode body, int readTimeoutMs) {
        String url = props.normalizedBaseUrl() + path;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(5_000);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestProperty("Accept", "application/json");
            String apiKey = props.getApiKey();
            if (apiKey != null && !apiKey.trim().isEmpty()) {
                conn.setRequestProperty("X-Gateway-Token", apiKey.trim());
            }
            if (body != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                byte[] bytes = MAPPER.writeValueAsBytes(body);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }
            int code = conn.getResponseCode();
            InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String text = readAll(in);
            if (code < 200 || code >= 300) {
                throw new VikaException("Vika 接口 " + method + " " + path + " 返回 HTTP " + code
                        + (text.isEmpty() ? "" : "：" + abbreviate(text, 200)), code);
            }
            return text.isEmpty() ? MAPPER.createObjectNode() : MAPPER.readTree(text);
        } catch (VikaException e) {
            throw e;
        } catch (Exception e) {
            throw new VikaException("Vika 接口 " + method + " " + path + " 调用失败：" + e.getMessage(), e);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private String readAll(InputStream in) throws Exception {
        if (in == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    static String abbreviate(String text, int max) {
        if (text == null) {
            return "";
        }
        String oneLine = text.replaceAll("\\s+", " ").trim();
        return oneLine.length() <= max ? oneLine : oneLine.substring(0, max) + "…";
    }
}
