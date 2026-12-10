package com.auv.dep.controller;

import com.fasterxml.jackson.annotation.JsonInclude;

import com.auv.dep.common.ApiResult;
import com.auv.dep.common.TaskInputException;
import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.service.ChatHistoryService;
import com.auv.dep.service.LeaderChatPeer;
import com.auv.dep.interceptor.LoginInterceptor;
import com.auv.dep.service.VikaNativeWorkOrderService;
import org.springframework.http.MediaType;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import javax.servlet.http.HttpServletRequest;
import java.util.Collections;

@Controller
public class LeaderChatController {
    private static final int MAX_MESSAGE_CHARS = 4_000;
    private final VikaNativeWorkOrderService work;
    private final ChatHistoryService conversations;
    private final LeaderChatPeer peer;

    public LeaderChatController(VikaNativeWorkOrderService work, ChatHistoryService conversations, LeaderChatPeer peer) {
        this.work = work;
        this.conversations = conversations;
        this.peer = peer;
    }

    @GetMapping("/api/chat/leader")
    @ResponseBody
    public ResponseEntity<?> history(HttpSession session, HttpServletRequest request,
                                     @RequestParam(name = "access", required = false) String access) {
        SysUser user = user(session);
        work.requireAccess(user.getUsername());
        if ("check".equals(access)) {
            // Lightweight entitlement check for Node: never load history here.
            if (peer.enabled() && !peer.authorizes(request)) {
                return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ApiResult.fail("不存在"));
            }
            return ResponseEntity.ok(ApiResult.ok(Collections.emptyList()));
        }
        if (peer.enabled() && !peer.authorizes(request)) return peer.relay(request, null);
        return ResponseEntity.ok(ApiResult.ok(conversations.history(user.getId())));
    }

    @GetMapping("/api/internal/original-app/leader-history")
    @ResponseBody
    public ResponseEntity<?> legacyHistory(HttpSession session, HttpServletRequest request,
                                           @RequestParam(name = "access", required = false) String access) {
        Object subject = request.getAttribute(LoginInterceptor.VERIFIED_OWNER_SUBJECT_ATTR);
        if (!peer.enabled() || !peer.authorizes(request) || !request.isRequestedSessionIdFromCookie()
                || !(subject instanceof Integer)) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ApiResult.fail("不存在"));
        }
        SysUser user = user(session);
        if (!subject.equals(user.getId())) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(ApiResult.fail("不存在"));
        }
        work.requireAccess(user.getUsername());
        if ("check".equals(access)) {
            return ResponseEntity.ok(ApiResult.ok(Collections.emptyList()));
        }
        return ResponseEntity.ok(ApiResult.ok(conversations.history(user.getId())));
    }

    @PostMapping(value = "/api/chat/leader", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseBody
    public ResponseEntity<?> chat(@RequestBody Message message, HttpSession session, HttpServletRequest request) {
        SysUser user = user(session);
        work.requireAccess(user.getUsername());
        message.text = required(message.text, "消息");
        if (peer.enabled()) return peer.relay(request, message);
        if (message.attachmentId != null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(ApiResult.fail("随消息发送附件暂不可用。"));
        }
        return ResponseEntity.ok(ApiResult.ok(conversations.chat(user.getId(), message.text, message.requestId)));
    }

    @PostMapping(value = "/api/chat/attachments", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseBody
    public ResponseEntity<?> upload(HttpServletRequest request, HttpSession session) {
        work.requireAccess(user(session).getUsername());
        return peer.relayAttachment(request, null);
    }

    @GetMapping({"/api/chat/attachments", "/api/chat/attachments/{id}"})
    @ResponseBody
    public ResponseEntity<?> attachments(HttpServletRequest request, HttpSession session,
                                         @PathVariable(name = "id", required = false) String id) {
        work.requireAccess(user(session).getUsername());
        return peer.relayAttachment(request, id);
    }

    @PostMapping(value = "/api/chat/leader/work-orders", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseBody
    public ApiResult createWorkOrder(@RequestBody WorkOrder order, HttpSession session) {
        SysUser user = user(session);
        work.requireAccess(user.getUsername());
        Task task = new Task();
        task.setTitle(required(order.title, "任务标题", 200));
        task.setContent(required(order.content, "需求说明"));
        task.setPriority(order.priority == null ? "中" : order.priority);
        if (!java.util.Arrays.asList("高", "中", "低").contains(task.getPriority())) throw new TaskInputException("优先级不合法");
        task.setRequiredSkill(optionalSkill(order.requiredSkill));
        return ApiResult.ok(work.enqueue(task, user.getId(), order.requestId, false));
    }

    @GetMapping("/api/chat/leader/work-orders/{id}/evidence")
    @ResponseBody
    public ApiResult evidence(@org.springframework.web.bind.annotation.PathVariable int id, HttpSession session) {
        SysUser user=user(session);
        work.requireAccess(user.getUsername());
        return ApiResult.ok(work.evidence(id,user.getId()));
    }

    @PostMapping("/api/chat/leader/work-orders/{id}/confirm-delivery")
    @ResponseBody
    public ApiResult confirmDelivery(@org.springframework.web.bind.annotation.PathVariable int id,
                                     @RequestBody Confirmation body,HttpSession session) {
        SysUser user=user(session);
        work.requireAccess(user.getUsername());
        work.confirmDelivery(id,user.getId(),body.snapshot,body.keys,body.attested);
        return ApiResult.ok("成果已人工核对");
    }

    public static class Confirmation {
        public String snapshot;
        public java.util.List<String> keys;
        public boolean attested;
    }

    private SysUser user(HttpSession session) {
        return (SysUser) session.getAttribute("loginUser");
    }

    private String required(String value, String field) {
        return required(value, field, MAX_MESSAGE_CHARS);
    }

    private String optionalSkill(String value) {
        return value == null || value.trim().isEmpty() ? null : required(value, "所需技能", 100);
    }

    private String required(String value, String field, int limit) {
        if (value == null || value.trim().isEmpty()) {
            throw new TaskInputException(field + "不能为空");
        }
        if (value.length() > limit) {
            throw new TaskInputException(field + "最多允许 " + limit + " 个字符");
        }
        return value.trim();
    }

    public static class Message {
        public String text;
        public String requestId;
        @JsonInclude(JsonInclude.Include.NON_NULL)
        public String attachmentId;
    }

    public static class WorkOrder {
        public String requestId;
        public String title;
        public String content;
        public String requiredSkill;
        public String priority;
    }
}
