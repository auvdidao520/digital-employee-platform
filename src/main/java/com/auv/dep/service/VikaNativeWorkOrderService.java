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
    private final String token;

    public VikaNativeWorkOrderService(TaskService tasks, DataSource dataSource,
                                      PlatformTransactionManager manager,
                                      @Value("${dep.vika.bridge-url:}") String baseUrl,
                                      @Value("${dep.vika.username:}") String username,
                                      @Value("${dep.vika.bridge-token:}") String token) {
        this.tasks = tasks;
        this.db = new JdbcTemplate(dataSource);
        this.tx = new TransactionTemplate(manager);
        this.baseUrl = baseUrl;
        this.username = username;
        this.token = token;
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

    private JsonNode call(org.springframework.http.HttpMethod method, String path, Object payload, String binding) {
        org.springframework.http.HttpHeaders headers = new org.springframework.http.HttpHeaders();
        headers.set("Authorization", "Bearer " + token);
        if (binding != null) headers.set("X-DEP-Binding", binding);
        if (payload != null) headers.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
        return bridge.exchange(baseUrl + path, method,
                new org.springframework.http.HttpEntity<>(payload, headers), JsonNode.class).getBody();
    }

    private String readyBinding() {
        if (!baseUrl.isEmpty() && token.length() >= 32) {
            try {
                JsonNode health = call(org.springframework.http.HttpMethod.GET, "/health", null, null);
                if (health != null && health.path("ready").asBoolean()) {
                    String id = health.path("binding").asText();
                    if (id.matches("[0-9a-fA-F-]{36}")) return id;
                }
            } catch (RestClientException ignored) { }
        }
        throw new TaskStateException("数字领导的派工服务暂时不可用，请核对桥接配置");
    }

    @Transactional
    public Task enqueue(Task draft, int userId, String requestId, boolean chat) {
        if (!authorizedOwner(userId)) throw new TaskInputException("当前账号没有派工权限");
        if (requestId == null || !requestId.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))
            throw new TaskInputException("缺少有效请求标识，请刷新页面");
        String brief = draft.getContent();
        if (draft.getRequiredSkill() != null && !draft.getRequiredSkill().isEmpty())
            brief += "\n所需技能：" + draft.getRequiredSkill();
        final String payload = brief;
        List<Map<String,Object>> previous = db.queryForList("SELECT n.*,t.creator_id FROM native_vika_order n"
                + " JOIN task t ON t.id=n.platform_task_id WHERE n.request_id=?", requestId);
        if (!previous.isEmpty()) {
            Map<String,Object> old = previous.get(0);
            if (((Number)old.get("creator_id")).intValue() != userId
                    || !java.util.Objects.equals(old.get("payload_title"), draft.getTitle())
                    || !java.util.Objects.equals(old.get("payload_text"), payload)
                    || !java.util.Objects.equals(old.get("request_priority"), draft.getPriority())
                    || !java.util.Objects.equals(old.get("request_skill"), draft.getRequiredSkill())
                    || chat != (old.get("chat_request_id") != null))
                throw new TaskInputException("请求标识已被不同工单使用");
            return tasks.detail(((Number)old.get("platform_task_id")).intValue()).getTask();
        }
        String binding = readyBinding();
        Task task = tasks.create(draft, userId);
        String eventKey = task.getId() + "-" + java.util.UUID.randomUUID();
        String text = heading(task.getId()) + "已登记，等待数字领导派工。";
        if (chat) db.update("INSERT INTO leader_chat_turn (request_id,user_id,user_message,reply,status)"
                + " VALUES (?,?,?,?, 'complete')", requestId, userId, draft.getContent(), text);
        db.update("INSERT INTO native_vika_order (platform_task_id,chat_request_id,queued_at_ms,request_id,"
                        + "event_key,binding_id,payload_title,payload_text,request_priority,request_skill,next_poll_at)"
                        + " VALUES (?,?,?,?,?,?,?,?,?,?,0)",
                task.getId(), chat ? requestId : null, System.currentTimeMillis(), requestId,
                eventKey, binding, draft.getTitle(), payload, draft.getPriority(), draft.getRequiredSkill());
        return task;
    }

    public String heading(int taskId) {
        return "**[工单 #" + taskId + "](task/detail/" + taskId + ")**\n\n";
    }

    @Scheduled(fixedDelay = 2500)
    public void synchronize() {
        if (baseUrl.isEmpty() || username.isEmpty() || token.length() < 32) return;
        long now = System.currentTimeMillis();
        List<Pending> pending = db.query("SELECT n.*,t.creator_id FROM native_vika_order n LEFT JOIN task t"
                        + " ON t.id=n.platform_task_id WHERE n.finished=0 AND n.next_poll_at<=?"
                        + " ORDER BY n.next_poll_at,n.platform_task_id LIMIT 20",
                (row, index) -> new Pending(row.getInt("platform_task_id"), row.getString("chat_request_id"),
                        row.getString("stage"), row.getLong("queued_at_ms"), row.getString("event_key"),
                        row.getString("binding_id"), row.getString("payload_title"), row.getString("payload_text"),
                        row.getInt("creator_id"), row.getLong("next_poll_at"), row.getString("observation")), now);
        for (Pending item : pending) {
            if (System.currentTimeMillis() - now > 8000) break;
            // Advance the due time before I/O. An unavailable item cannot occupy
            // the first page forever, and concurrent ticks cannot claim the same row.
            long next = System.currentTimeMillis() + 5000;
            if (db.update("UPDATE native_vika_order SET next_poll_at=? WHERE platform_task_id=?"
                            + " AND finished=0 AND next_poll_at=?", next, item.id, item.nextPoll) != 1) continue;
            try {
                if (!authorizedOwner(item.owner)) {
                    apply(item, "authorization-suspended", "执行受阻", "派工授权已暂停，未继续投递。", null, true);
                    continue;
                }
                if (item.key == null || item.binding == null) {
                    apply(item, "reconciliation-required", "待核对", "旧工单缺少可靠身份，禁止自动重投。", null, true);
                    continue;
                }
                if ("pending".equals(item.stage)) submit(item);
                JsonNode result = call(org.springframework.http.HttpMethod.GET, "/work-orders/" + item.key, null, item.binding);
                if (result == null || !item.key.equals(result.path("key").asText())
                        || !item.binding.equals(result.path("binding").asText())) {
                    apply(item, "reconciliation-required", "待核对", "桥接关联证据不一致。", null, true);
                    continue;
                }
                observe(item, result);
            } catch (org.springframework.web.client.HttpClientErrorException e) {
                apply(item, "reconciliation-required", "待核对", "桥接拒绝请求，须人工核对身份或参数。", null, true);
            } catch (RuntimeException unavailable) {
                // Failures are isolated to this row; retry at bounded interval.
                db.update("UPDATE native_vika_order SET next_poll_at=? WHERE platform_task_id=? AND finished=0",
                        System.currentTimeMillis() + 30_000, item.id);
            }
        }
    }

    private void submit(Pending item) {
        Map<String,Object> payload = new LinkedHashMap<>();
        payload.put("key", item.key);
        payload.put("title", item.title);
        payload.put("text", item.text);
        JsonNode ack = call(org.springframework.http.HttpMethod.POST, "/work-orders", payload, item.binding);
        if (ack == null || !ack.path("queued").asBoolean() || !item.key.equals(ack.path("key").asText())
                || !item.binding.equals(ack.path("binding").asText()))
            throw new TaskStateException("桥接未确认队列登记");
        if (db.update("UPDATE native_vika_order SET stage='queued' WHERE platform_task_id=?"
                + " AND finished=0 AND stage='pending' AND binding_id=?", item.id, item.binding) == 1)
            item.stage = "queued";
    }

    private void observe(Pending item, JsonNode result) {
        JsonNode orders = result.path("orders");
        if (!orders.isArray() || orders.size() == 0) {
            if (System.currentTimeMillis() - item.queuedAt > 120_000)
                apply(item, "unconfirmed", "待核对", "尚未确认原生工单，禁止重新派工。", null, false);
            return;
        }
        List<String> ids = new ArrayList<>(), questions = new ArrayList<>(), drafts = new ArrayList<>();
        boolean running = false, queued = false, waiting = false, blocked = false;
        boolean failed = false, dropped = false, stopped = false, allDone = true;
        for (JsonNode order : orders) {
            ids.add(order.path("id").asText());
            String state = order.path("status").asText();
            allDone &= "done".equals(state);
            switch (state) {
                case "done": if (!order.path("draft").asText().trim().isEmpty()) drafts.add(order.path("draft").asText()); break;
                case "queued": queued = true; break;
                case "waiting": waiting = true; questions.add(order.path("question").asText()); break;
                case "blocked": blocked = true; break;
                case "failed": failed = true; break;
                case "dropped": dropped = true; break;
                case "stopped": stopped = true; break;
                default: running = true;
            }
        }
        String stage, status, message;
        if (waiting) { stage="waiting"; status="待答复"; message="数字员工需要补充信息。网页暂不支持续跑，请在原生侧处理。\n" + String.join("\n", questions); }
        else if (blocked) { stage="blocked"; status="执行受阻"; message="原生工单执行受阻，等待原生侧处理。"; }
        else if (running || queued) { stage=running?"running":"assigned"; status=running?"执行中":"待接单"; message="原生工单仍在执行或排队。"; }
        else if (failed || stopped || dropped) {
            stage=failed?"failed":stopped?"stopped":"dropped";
            status=failed?"执行失败":stopped?"已停止":"已关闭";
            message="存在未成功的原生终态，暂不支持网页重试。";
        } else {
            // Internal SQLite drafts are observation only; replies are unclassified.
            // Even all currently observed orders done does not prove final delivery.
            stage="delivery-unconfirmed"; status="待核对";
            message="原生工单已结束，成果尚未确认；不能自动进入待审核。";
        }
        String summary=message + "\n\n原生工单：" + String.join("、",ids);
        String observation=result.toString();
        if (observation.length()>1_000_000) {
            apply(item,"reconciliation-required","待核对","观测证据超出 PoC 保存上限，请人工核对。",null,true);
            return;
        }
        // Persist observations, not an inferred final deliverable. Keep polling for late orders.
        apply(item,stage,status,summary,observation,false);
    }

    private void apply(Pending item, String stage, String taskStatus, String message, String observation, boolean finished) {
        if (stage.equals(item.stage) && java.util.Objects.equals(observation,item.observation) && !finished) return;
        tx.execute(status -> {
            int updated=db.update("UPDATE native_vika_order SET stage=?,finished=?,observation=?"
                            + " WHERE platform_task_id=? AND finished=0 AND stage=? AND binding_id IS ?",
                    stage,finished?1:0,observation,item.id,item.stage,item.binding);
            if (updated != 1) return null;
            db.update("UPDATE task SET status=? WHERE id=?",taskStatus,item.id);
            db.update("INSERT INTO task_step(task_id,content,source) VALUES (?,?,?)",item.id,
                    message.length()>500?message.substring(0,500):message,"Vika 原生观测");
            if (item.chatRequestId!=null) db.update("UPDATE leader_chat_turn SET reply=? WHERE request_id=?",
                    heading(item.id)+message,item.chatRequestId);
            return null;
        });
    }

    private static class Pending {
        final int id,owner;
        final String chatRequestId,key,binding,title,text,observation;
        final long queuedAt,nextPoll;
        String stage;
        Pending(int id,String chatRequestId,String stage,long queuedAt,String key,String binding,
                String title,String text,int owner,long nextPoll,String observation) {
            this.id=id;this.chatRequestId=chatRequestId;this.stage=stage;this.queuedAt=queuedAt;
            this.key=key;this.binding=binding;this.title=title;this.text=text;this.owner=owner;
            this.nextPoll=nextPoll;this.observation=observation;
        }
    }
}
