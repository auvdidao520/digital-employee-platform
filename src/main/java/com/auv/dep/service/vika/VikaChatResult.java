package com.auv.dep.service.vika;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.List;

/**
 * POST /bot/v1/chat 的同步响应（字段与 OVSA 的 ChatResponse 对应，
 * 出处：bot/vikingbot/channels/openapi_models.py）。
 * events 为中间事件数组，每项含 type / data / timestamp，
 * type 取值见 EventType：tool_call / tool_result / reasoning / iteration / response 等。
 */
public class VikaChatResult {
    private String sessionId;
    private String responseId;
    private String message;
    private List<JsonNode> events = new ArrayList<>();

    public String getSessionId() { return sessionId; }
    public void setSessionId(String sessionId) { this.sessionId = sessionId; }
    public String getResponseId() { return responseId; }
    public void setResponseId(String responseId) { this.responseId = responseId; }
    public String getMessage() { return message; }
    public void setMessage(String message) { this.message = message; }
    public List<JsonNode> getEvents() { return events; }
    public void setEvents(List<JsonNode> events) { this.events = events; }
}
