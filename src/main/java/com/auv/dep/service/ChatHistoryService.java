package com.auv.dep.service;

import com.auv.dep.entity.Task;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import javax.sql.DataSource;
import java.util.List;

@Service
public class ChatHistoryService {
    private static final String NATIVE_REPORT = "Vika 原生回报（工单送达仍待核对）\n\n";
    private static final String CONFIRMED_REPORT = "成果经人工核对，等待业务审核。\n\n";
    private final JdbcTemplate db;
    private final VikaNativeWorkOrderService work;

    public ChatHistoryService(DataSource dataSource, VikaNativeWorkOrderService work) {
        this.db = new JdbcTemplate(dataSource);
        this.work = work;
    }

    public List<Turn> history(int userId) {
        return db.query("SELECT c.user_message, c.reply, c.status, t.id AS task_id,"
                        + " t.status AS task_status, COALESCE(n.finished=0 AND t.id IS NOT NULL,0) AS active"
                        + " FROM leader_chat_turn c LEFT JOIN native_vika_order n ON n.chat_request_id=c.request_id"
                        + " LEFT JOIN task t ON t.id=n.platform_task_id AND t.creator_id=c.user_id"
                        + " WHERE c.user_id=? ORDER BY c.id",
                (row, index) -> {
                    int orderId = row.getInt("task_id");
                    return present(row.getString("user_message"), row.getString("reply"), row.getString("status"),
                            row.getBoolean("active"), orderId, row.getString("task_status"),
                            orderId > 0 ? work.heading(orderId) : null);
                }, userId);
    }

    public String chat(int userId, String text, String requestId) {
        Task draft = new Task();
        draft.setTitle(text.codePoints().limit(48).collect(StringBuilder::new,
                StringBuilder::appendCodePoint, StringBuilder::append).toString());
        draft.setContent(text);
        draft.setPriority("中");
        Task created = work.enqueue(draft, userId, requestId, true);
        return work.heading(created.getId()) + "已登记，等待数字领导派工。";
    }

    // Project the legacy reply format without changing the stored text or its meaning.
    // Only interpret service-owned wrappers for a work order joined to this owner and turn.
    static Turn present(String user, String reply, String status, boolean active,
                        int orderId, String orderStatus, String heading) {
        if (!"complete".equals(status) || reply == null || orderId <= 0 || heading == null
                || !reply.startsWith(heading)) {
            return new Turn(user, reply, status, active, reply, null);
        }
        String content = reply.substring(heading.length());
        if (content.startsWith(NATIVE_REPORT)) {
            return new Turn(user, reply, status, active, content.substring(NATIVE_REPORT.length()),
                    new WorkOrder(orderId, orderStatus, "已收到 Vika 回报，工单送达仍待核对。"));
        }
        if (content.startsWith(CONFIRMED_REPORT)) {
            return new Turn(user, reply, status, active, content.substring(CONFIRMED_REPORT.length()),
                    new WorkOrder(orderId, orderStatus, "成果已核对，等待业务审核。"));
        }
        return new Turn(user, reply, status, active, null, new WorkOrder(orderId, orderStatus, content));
    }

    public static final class WorkOrder {
        public final int id;
        public final String status;
        public final String note;

        private WorkOrder(int id, String status, String note) {
            this.id = id;
            this.status = status;
            this.note = note;
        }
    }

    public static class Turn {
        public final String user;
        public final String assistant;
        public final String status;
        public final boolean active;
        public final String assistantMarkdown;
        public final WorkOrder workOrder;

        private Turn(String user, String assistant, String status, boolean active,
                     String assistantMarkdown, WorkOrder workOrder) {
            this.user = user;
            this.assistant = assistant;
            this.status = status;
            this.active = active;
            this.assistantMarkdown = assistantMarkdown;
            this.workOrder = workOrder;
        }
    }
}
