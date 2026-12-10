package com.auv.dep.service;

import com.auv.dep.common.TaskInputException;
import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.Task;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import javax.sql.DataSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class VikaNativeWorkOrderService {
    private static final Logger log = LoggerFactory.getLogger(VikaNativeWorkOrderService.class);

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
            com.auv.dep.vo.TaskDetailVO existing =
                    tasks.detail(userId, ((Number)old.get("platform_task_id")).intValue());
            if (existing == null) throw new TaskInputException("工单不存在");
            return existing.getTask();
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
        boolean running = false, queued = false, waiting = false, blocked = false, unknown = false;
        boolean failed = false, dropped = false, stopped = false;
        for (JsonNode order : orders) {
            ids.add(order.path("id").asText());
            String state = order.path("status").asText();
            switch (state) {
                case "done": if (!order.path("draft").asText().trim().isEmpty()) drafts.add(order.path("draft").asText()); break;
                case "queued": queued = true; break;
                case "waiting": waiting = true; questions.add(order.path("question").asText()); break;
                case "blocked": blocked = true; break;
                case "failed": failed = true; break;
                case "dropped": dropped = true; break;
                case "stopped": stopped = true; break;
                case "working": case "running": running = true; break;
                default: unknown = true;
            }
        }
        String stage, status, message;
        if (unknown) { stage="unconfirmed"; status="待核对"; message="发现未知原生状态，请核对部署版本。"; }
        else if (waiting) { stage="waiting"; status="待答复"; message="数字员工需要补充信息。网页暂不支持续跑，请在原生侧处理。\n" + String.join("\n", questions); }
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
        if (item.chatRequestId != null && "delivery-unconfirmed".equals(stage) && ids.size() == 1) {
            displayNativeReport(item, ids.get(0), observation);
        }
    }

    // Display a genuine completed report for its original chat turn. This is not
    // a delivery receipt or owner attestation, and does not change the work order state.
    private void displayNativeReport(Pending item, String taskId, String observation) {
        JsonNode response;
        try {
            response = call(org.springframework.http.HttpMethod.GET, "/work-order-results/" + item.key, null, item.binding);
        } catch (RestClientException unavailable) {
            // Older bridges or transient transport errors must not block manual review.
            log.warn("原生回报展示跳过：工单 {} 的桥接结果接口不可用：{}", item.key, unavailable.getMessage());
            return;
        }
        if (response == null || !item.key.equals(response.path("key").asText())
                || !item.binding.equals(response.path("binding").asText())) return;
        JsonNode result = response.path("result");
        if (!"result".equals(result.path("state").asText())
                || !taskId.equals(result.path("taskId").asText())
                || !result.path("round").isIntegralNumber() || result.path("round").asLong() < 1
                || !result.path("reportId").isIntegralNumber() || result.path("reportId").asLong() < 1) return;
        String draft = result.path("draft").asText("");
        String body = StringUtils.hasText(draft) ? draft : result.path("summary").asText("");
        if (body.length() > 65536 || !StringUtils.hasText(body) || !authorizedOwner(item.owner)) return;
        String reply = heading(item.id) + "Vika \u539f\u751f\u56de\u62a5\uff08\u5de5\u5355\u9001\u8fbe\u4ecd\u5f85\u6838\u5bf9\uff09\n\n" + body;
        db.update("UPDATE leader_chat_turn SET reply=? WHERE request_id=? AND user_id=? AND reply<>?"
                        + " AND EXISTS (SELECT 1 FROM native_vika_order n JOIN task t ON t.id=n.platform_task_id"
                        + " WHERE n.platform_task_id=? AND n.chat_request_id=leader_chat_turn.request_id"
                        + " AND t.creator_id=? AND n.finished=0 AND n.stage='delivery-unconfirmed'"
                        + " AND n.binding_id=? AND n.observation=?)",
                reply,item.chatRequestId,item.owner,reply,item.id,item.owner,item.binding,observation);
    }

    private void apply(Pending item, String stage, String taskStatus, String message, String observation, boolean finished) {
        if (stage.equals(item.stage) && java.util.Objects.equals(observation,item.observation) && !finished) return;
        tx.execute(status -> {
            int updated=db.update("UPDATE native_vika_order SET stage=?,finished=?,observation=?"
                            + " WHERE platform_task_id=? AND finished=0 AND stage=? AND binding_id IS ?",
                    stage,finished?1:0,observation,item.id,item.stage,item.binding);
            if (updated != 1) return null;
            db.update("UPDATE task SET status=? WHERE id=?",taskStatus,item.id);
            db.update("INSERT INTO task_step(task_id,content,source,space_id)"
                            + " SELECT id,?,?,space_id FROM task WHERE id=?",
                    message.length()>500?message.substring(0,500):message,"Vika 原生观测",item.id);
            if (item.chatRequestId!=null) db.update("UPDATE leader_chat_turn SET reply=? WHERE request_id=?",
                    heading(item.id)+message,item.chatRequestId);
            return null;
        });
    }

    private static String sha256(String text) {
        try {
            byte[] bytes = java.security.MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte value : bytes) hex.append(String.format("%02x", value & 255));
            return hex.toString();
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    private Map<String,Object> evidenceRow(int id,int owner) {
        if (!authorizedOwner(owner)) throw new TaskInputException("当前账号没有核对权限");
        List<Map<String,Object>> rows=db.queryForList("SELECT n.* FROM native_vika_order n JOIN task t"
                + " ON t.id=n.platform_task_id WHERE n.platform_task_id=? AND t.creator_id=?",id,owner);
        if (rows.isEmpty()) throw new TaskInputException("原生工单不存在");
        return rows.get(0);
    }

    private JsonNode parseObservation(String raw) {
        try { return new com.fasterxml.jackson.databind.ObjectMapper().readTree(raw); }
        catch (Exception e) { throw new TaskStateException("观测证据不可读取，请人工核对"); }
    }

    /** Evidence is explicitly unclassified. Only the owner can attest to a selected durable reply. */
    public Map<String,Object> evidence(int id,int owner) {
        Map<String,Object> row=evidenceRow(id,owner);
        String raw=(String)row.get("observation");
        Map<String,Object> view=new LinkedHashMap<>();
        view.put("stage",row.get("stage"));
        if (raw!=null) {
            view.put("snapshot",sha256(raw));
            JsonNode snapshot=parseObservation(raw);
            view.put("orders",snapshot.path("orders"));
            view.put("delivered",snapshot.path("delivered"));
            if (row.get("confirmation")!=null) view.put("confirmation",parseObservation((String)row.get("confirmation")));
        }
        return view;
    }

    public void confirmDelivery(int id,int owner,String snapshot,List<String> keys,boolean attested) {
        if (!attested || keys==null || keys.isEmpty() || keys.size()>100 || keys.contains(null)
                || new java.util.HashSet<>(keys).size()!=keys.size())
            throw new TaskInputException("请核实原生工单与成果，并选择实际交付回传");
        Map<String,Object> row=evidenceRow(id,owner);
        String raw=(String)row.get("observation"), binding=(String)row.get("binding_id"), key=(String)row.get("event_key");
        if (!"delivery-unconfirmed".equals(row.get("stage")) || raw==null || binding==null || key==null
                || !sha256(raw).equals(snapshot))
            throw new TaskStateException("证据已变化或尚不可核对，请刷新");
        JsonNode observed=parseObservation(raw);
        JsonNode latest;
        try { latest=call(org.springframework.http.HttpMethod.GET,"/work-orders/"+key,null,binding); }
        catch (RestClientException e) { throw new TaskStateException("无法重新核对原生状态，请稍后再试"); }
        if (latest==null || !observed.equals(latest) || !binding.equals(latest.path("binding").asText())
                || !key.equals(latest.path("key").asText()))
            throw new TaskStateException("原生证据已变化，请等待同步后重新核对");
        JsonNode orders=latest.path("orders"), delivered=latest.path("delivered");
        if (!orders.isArray() || orders.size()==0 || !delivered.isArray())
            throw new TaskStateException("缺少原生工单或持久化回传证据");
        for (JsonNode order:orders) if (!"done".equals(order.path("status").asText()))
            throw new TaskStateException("仍有未结束工单");
        Map<String,String> valid=new LinkedHashMap<>();
        for (JsonNode receipt:delivered) {
            String receiptKey=receipt.path("idempotencyKey").asText(""), body=receipt.path("body").asText("");
            if (!receiptKey.isEmpty() && !body.trim().isEmpty() && "message.reply".equals(receipt.path("action").asText())
                    && (key+":a1").equals(receipt.path("messageId").asText())
                    && sha256(body).equals(receipt.path("bodySha256").asText()))
                valid.put(receiptKey,body);
        }
        List<String> selected=new ArrayList<>();
        for (String receiptKey:keys) {
            if (!valid.containsKey(receiptKey)) throw new TaskInputException("所选回传无可靠持久化证据");
            selected.add(valid.get(receiptKey));
        }
        String output=String.join("\n\n---\n\n",selected);
        Map<String,Object> audit=new LinkedHashMap<>();
        audit.put("type","owner-attestation");
        audit.put("ownerId",owner);
        audit.put("confirmedAtMs",System.currentTimeMillis());
        audit.put("snapshotSha256",snapshot);
        audit.put("receiptKeys",new ArrayList<>(keys));
        audit.put("outputSha256",sha256(output));
        String confirmation=new com.fasterxml.jackson.databind.ObjectMapper().valueToTree(audit).toString();
        tx.execute(status -> {
            if (!authorizedOwner(owner)) throw new TaskInputException("派工授权已撤销");
            int changed=db.update("UPDATE native_vika_order SET stage='delivery-confirmed',finished=1,confirmation=?"
                            + " WHERE platform_task_id=? AND stage='delivery-unconfirmed' AND finished=0"
                            + " AND binding_id=? AND observation=?",confirmation,id,binding,raw);
            if (changed!=1) throw new TaskStateException("证据已变化，请刷新");
            if (db.update("UPDATE task SET status='待审核',submit_time=CURRENT_TIMESTAMP,deliverable=? WHERE id=? AND creator_id=? AND status='待核对'",
                    output,id,owner)!=1) throw new TaskStateException("工单状态已变化");
            db.update("INSERT INTO task_step(task_id,content,source,space_id)"
                            + " SELECT id,?,?,space_id FROM task WHERE id=?",
                    "空间主人已人工核实选定回传与原生工单结束情况；待业务审核。","人工核对",id);
            db.update("UPDATE leader_chat_turn SET reply=? WHERE request_id=?",
                    heading(id)+"成果经人工核对，等待业务审核。\n\n"+output,row.get("chat_request_id"));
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
