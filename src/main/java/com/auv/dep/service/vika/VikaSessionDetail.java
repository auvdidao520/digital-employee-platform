package com.auv.dep.service.vika;

import java.util.ArrayList;
import java.util.List;

/**
 * GET /bot/v1/sessions/{id} 的会话详情（字段与 OVSA 的 SessionDetailResponse 对应，
 * 出处：bot/vikingbot/channels/openapi_models.py）。此路径只有消息级记录，
 * 工具调用等事件细节只在 chat 同步响应里返回。
 */
public class VikaSessionDetail {

    /** 会话消息：role 取值 user / assistant / system / tool */
    public static class Message {
        private String role;
        private String content;

        public String getRole() { return role; }
        public void setRole(String role) { this.role = role; }
        public String getContent() { return content; }
        public void setContent(String content) { this.content = content; }
    }

    private String sessionId;
    private List<Message> messages = new ArrayList<>();

    /** 最后一条 assistant 消息（Vika 的执行回复），没有返回 null */
    public String lastAssistantContent() {
        String found = null;
        for (Message m : messages) {
            if ("assistant".equals(m.getRole()) && m.getContent() != null && !m.getContent().isEmpty()) {
                found = m.getContent();
            }
        }
        return found;
    }

    public String getSessionId() { return sessionId; }
    public void setSessionId(String sessionId) { this.sessionId = sessionId; }
    public List<Message> getMessages() { return messages; }
    public void setMessages(List<Message> messages) { this.messages = messages; }
}
