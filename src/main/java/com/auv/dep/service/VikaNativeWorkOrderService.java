package com.auv.dep.service;

import com.auv.dep.common.TaskInputException;
import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.Task;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import javax.sql.DataSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class VikaNativeWorkOrderService {
    private final TaskService tasks;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final RestTemplate bridge;
    private final String baseUrl;
    private final String username;

    public VikaNativeWorkOrderService(TaskService tasks, DataSource dataSource,
                                      PlatformTransactionManager manager,
                                      @Value("${dep.vika.bridge-url:}") String baseUrl,
                                      @Value("${dep.vika.username:}") String username) {
        this.tasks = tasks;
        this.db = new JdbcTemplate(dataSource);
        this.tx = new TransactionTemplate(manager);
        this.baseUrl = baseUrl;
        this.username = username;
        SimpleClientHttpRequestFactory transport = new SimpleClientHttpRequestFactory();
        transport.setConnectTimeout(1500);
        transport.setReadTimeout(5500);
        this.bridge = new RestTemplate(transport);
    }

    /**
     * Until #67 is merged, all business views share the legacy DB.
     * With native mode configured, or any native history present even after
     * disabling it, allow only the same designated OWNER. Changing the
     * configured username cannot transfer existing task data.
     */
    public boolean businessAccessAllowed(Object login) {
        Integer count = db.queryForObject("SELECT COUNT(*) FROM native_vika_order", Integer.class);
        if (baseUrl.isEmpty() && username.isEmpty() && count != null && count == 0) return true;
        if (!(login instanceof com.auv.dep.entity.SysUser)) return false;
        com.auv.dep.entity.SysUser user = (com.auv.dep.entity.SysUser) login;
        if (!com.auv.dep.entity.SysUser.TYPE_OWNER.equals(user.getAccountType())
                || !username.equals(user.getUsername())) return false;
        Integer mismatched = db.queryForObject("SELECT COUNT(*) FROM native_vika_order n"
                + " LEFT JOIN task t ON t.id=n.platform_task_id"
                + " WHERE t.id IS NULL OR t.creator_id IS NULL OR t.creator_id<>?", Integer.class, user.getId());
        return mismatched != null && mismatched == 0;
    }

    private boolean authorizedOwner(int userId) {
        Integer count = db.queryForObject("SELECT COUNT(*) FROM sys_user WHERE id=? AND username=?"
                + " AND account_type='OWNER' AND status='启用' AND COALESCE(must_change_pwd,0)=0",
                Integer.class, userId, username);
        return count != null && count == 1;
    }

    public void requireAccess(String loginName) {
        if (username.isEmpty()) {
            throw new TaskStateException("数字领导的派工服务暂时不可用");
        }
        if (!username.equals(loginName)) {
            throw new TaskInputException("当前账号没有对话权限");
        }
    }

    public void requireReady() {
        if (!baseUrl.isEmpty()) {
            try {
                JsonNode health = bridge.getForObject(baseUrl + "/health", JsonNode.class);
                if (health != null && health.path("ready").asBoolean()) return;
            } catch (RestClientException ignored) {
                // 连接失败时由页面显示不可用状态。
            }
        }
        throw new TaskStateException("数字领导的派工服务暂时不可用，请稍后重试");
    }

    @Transactional
    public Task enqueue(Task draft, int userId, String chatRequestId) {
        if (!authorizedOwner(userId)) throw new TaskInputException("当前账号没有派工权限");
        Task task = tasks.create(draft, userId);
        db.update("INSERT INTO native_vika_order (platform_task_id, chat_request_id, queued_at_ms) VALUES (?, ?, ?)",
                task.getId(), chatRequestId, System.currentTimeMillis());
        String text = heading(task.getId()) + "已登记，等待数字领导派工。";
        if (chatRequestId != null) {
            db.update("UPDATE leader_chat_turn SET status='complete',reply=? WHERE request_id=? AND status='pending'",
                    text, chatRequestId);
        }
        return task;
    }

    public String heading(int taskId) {
        return "**[工单 #" + taskId + "](task/detail/" + taskId + ")**\n\n";
    }

    @Scheduled(fixedDelay = 2500)
    public void synchronize() {
        if (baseUrl.isEmpty() || username.isEmpty()) return;
        List<Pending> pending = db.query("SELECT platform_task_id, chat_request_id, stage, queued_at_ms"
                        + " FROM native_vika_order WHERE finished=0 ORDER BY platform_task_id LIMIT 20",
                (row, index) -> new Pending(row.getInt(1), row.getString(2), row.getString(3), row.getLong(4)));
        for (Pending item : pending) {
            try {
                com.auv.dep.vo.TaskDetailVO detail = tasks.detail(item.id);
                if (detail == null || detail.getTask().getCreatorId() == null
                        || !authorizedOwner(detail.getTask().getCreatorId())) continue;
                if ("pending".equals(item.stage)) submit(item);
                JsonNode result = bridge.getForObject(baseUrl + "/work-orders/" + item.id, JsonNode.class);
                if (result != null) synchronize(item, result.path("orders"));
            } catch (RestClientException unavailable) {
                // 已登记的工单保留在 SQLite，服务恢复后用同一事件 ID 重试。
                return;
            }
        }
    }

    private void submit(Pending item) {
        Task task = tasks.detail(item.id).getTask();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("id", item.id);
        payload.put("title", task.getTitle());
        String brief = task.getContent();
        if (task.getRequiredSkill() != null && !task.getRequiredSkill().isEmpty()) {
            brief += "\n所需技能：" + task.getRequiredSkill();
        }
        payload.put("text", brief);
        bridge.postForObject(baseUrl + "/work-orders", payload, JsonNode.class);
        db.update("UPDATE native_vika_order SET stage='queued' WHERE platform_task_id=? AND stage='pending'", item.id);
        item.stage = "queued";
    }

    private void synchronize(Pending item, JsonNode orders) {
        if (!orders.isArray() || orders.size() == 0) {
            if (System.currentTimeMillis() - item.queuedAt > 120_000) {
                apply(item, "unconfirmed", "待派发", "尚未确认原生工单，请在数字领导侧核对。", null, false);
            }
            return;
        }
        List<String> workers = new ArrayList<>();
        List<String> drafts = new ArrayList<>();
        List<String> questions = new ArrayList<>();
        boolean open = false;
        boolean running = false;
        boolean failed = false;
        for (JsonNode order : orders) {
            String worker = order.path("id").asText();
            workers.add(worker);
            String state = order.path("status").asText();
            String draft = order.path("draft").asText();
            if ("done".equals(state)) {
                if (!draft.trim().isEmpty()) drafts.add(draft);
                else failed = true;
            } else if ("failed".equals(state) || "blocked".equals(state)
                    || "stopped".equals(state) || "dropped".equals(state)) {
                failed = true;
            } else {
                open = true;
                running |= !"queued".equals(state);
                String question = order.path("question").asText();
                if (!question.isEmpty()) questions.add(question);
            }
        }
        String workerIds = String.join("、", workers);
        if (open) {
            String stage = questions.isEmpty() ? (running ? "running" : "assigned") : "waiting";
            String message = questions.isEmpty() ? (running ? "数字员工正在执行。" : "数字领导已派工，等待数字员工接单。")
                    : "数字员工需要补充信息：\n\n" + String.join("\n\n", questions);
            apply(item, stage, running ? "执行中" : "待接单",
                    message + "\n\n原生工单 " + workerIds, null, false);
        } else if (!failed) {
            apply(item, "done", "待审核", "数字员工已提交，等待审核。原生工单 " + workerIds,
                    String.join("\n\n---\n\n", drafts), true);
        } else {
            apply(item, "failed", "待派发", "数字员工未能完成执行。原生工单 " + workerIds,
                    drafts.isEmpty() ? null : String.join("\n\n---\n\n", drafts), true);
        }
    }

    private void apply(Pending item, String stage, String taskStatus, String message, String output, boolean finished) {
        if (stage.equals(item.stage) && !finished) return;
        tx.execute(status -> {
            db.update("UPDATE native_vika_order SET stage=?,finished=? WHERE platform_task_id=?",
                    stage, finished ? 1 : 0, item.id);
            db.update("UPDATE task SET status=?, deliverable=COALESCE(?,deliverable) WHERE id=?",
                    taskStatus, output, item.id);
            tasks.addStep(item.id, message);
            if (item.chatRequestId != null) {
                String reply = heading(item.id) + message + (output == null ? "" : "\n\n" + output);
                db.update("UPDATE leader_chat_turn SET reply=? WHERE request_id=?", reply, item.chatRequestId);
            }
            return null;
        });
    }

    private static class Pending {
        final int id;
        final String chatRequestId;
        final long queuedAt;
        String stage;

        Pending(int id, String chatRequestId, String stage, long queuedAt) {
            this.id = id;
            this.chatRequestId = chatRequestId;
            this.stage = stage;
            this.queuedAt = queuedAt;
        }
    }
}
