package com.auv.dep.service;

import com.auv.dep.entity.Task;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import javax.sql.DataSource;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

@Service
public class ChatHistoryService {
    private static final String NATIVE_REPORT = "Vika 原生回报（工单送达仍待核对）\n\n";
    private static final String CONFIRMED_REPORT = "成果经人工核对，等待业务审核。\n\n";
    private static final int MAX_TURNS = 100;
    private static final int MAX_FIELD_CHARS = 65_536;
    private static final int MAX_WINDOW_BYTES = 2 * 1024 * 1024;
    private static final String WINDOW_NOTICE =
            "旧工单记录较多，聊天中仅显示最近一部分；更早记录仍保留，可在工单列表查看。单条过长内容仅显示开头，原记录未删除。";
    private static final String CLIPPED_NOTICE = "\n\n（内容过长，聊天中仅显示开头；原记录未删除。）";
    private final JdbcTemplate db;
    private final VikaNativeWorkOrderService work;

    public ChatHistoryService(DataSource dataSource, VikaNativeWorkOrderService work) {
        this.db = new JdbcTemplate(dataSource);
        this.work = work;
    }

    public List<Turn> history(int userId) {
        // Read only a recent display window. Stored turns are never deleted;
        // the extra row tells us whether older records were left out.
        List<Row> newest = db.query("SELECT substr(c.user_message,1,?) AS user_message,"
                        + " COALESCE(length(c.user_message)>?,0) AS user_clipped,"
                        + " substr(c.reply,1,?) AS reply, COALESCE(length(c.reply)>?,0) AS reply_clipped,"
                        + " c.status, t.id AS task_id,"
                        + " t.status AS task_status, COALESCE(n.finished=0 AND t.id IS NOT NULL,0) AS active"
                        + " FROM leader_chat_turn c LEFT JOIN native_vika_order n ON n.chat_request_id=c.request_id"
                        + " LEFT JOIN task t ON t.id=n.platform_task_id AND t.creator_id=c.user_id"
                        + " WHERE c.user_id=? ORDER BY c.id DESC LIMIT ?",
                (row, index) -> {
                    int orderId = row.getInt("task_id");
                    Turn turn = present(row.getString("user_message"), row.getString("reply"), row.getString("status"),
                            row.getBoolean("active"), orderId, row.getString("task_status"),
                            orderId > 0 ? work.heading(orderId) : null);
                    return new Row(turn, row.getBoolean("user_clipped"), row.getBoolean("reply_clipped"));
                }, MAX_FIELD_CHARS, MAX_FIELD_CHARS, MAX_FIELD_CHARS, MAX_FIELD_CHARS, userId, MAX_TURNS + 1);
        boolean omitted = newest.size() > MAX_TURNS;
        List<Turn> selected = new ArrayList<>();
        int bytes = 0;
        boolean clipped = false;
        for (int i = 0; i < Math.min(newest.size(), MAX_TURNS); i++) {
            Row row = newest.get(i);
            Turn turn = row.display();
            int size = displayBytes(turn);
            if (!selected.isEmpty() && bytes + size > MAX_WINDOW_BYTES) {
                omitted = true;
                break;
            }
            selected.add(turn);
            bytes += size;
            clipped |= row.clipped();
        }
        Collections.reverse(selected);
        if (omitted || clipped) {
            selected.add(0, new Turn("系统提示", WINDOW_NOTICE, "complete", false, WINDOW_NOTICE, null));
        }
        return selected;
    }

    private static int displayBytes(Turn turn) {
        int bytes = 256 + utf8(turn.user) + utf8(turn.assistant) + utf8(turn.assistantMarkdown)
                + utf8(turn.status);
        if (turn.workOrder != null) bytes += utf8(turn.workOrder.status) + utf8(turn.workOrder.note);
        return bytes;
    }

    private static int utf8(String value) {
        return value == null ? 0 : value.getBytes(StandardCharsets.UTF_8).length;
    }

    private static final class Row {
        private final Turn turn;
        private final boolean userClipped;
        private final boolean replyClipped;

        private Row(Turn turn, boolean userClipped, boolean replyClipped) {
            this.turn = turn;
            this.userClipped = userClipped;
            this.replyClipped = replyClipped;
        }

        private boolean clipped() { return userClipped || replyClipped; }

        private Turn display() {
            if (!clipped()) return turn;
            WorkOrder order = turn.workOrder;
            if (replyClipped && order != null && order.note != null) {
                order = new WorkOrder(order.id, order.status, order.note + CLIPPED_NOTICE);
            }
            return new Turn(userClipped ? turn.user + CLIPPED_NOTICE : turn.user,
                    replyClipped && turn.assistant != null ? turn.assistant + CLIPPED_NOTICE : turn.assistant,
                    turn.status, turn.active,
                    replyClipped && turn.assistantMarkdown != null
                            ? turn.assistantMarkdown + CLIPPED_NOTICE : turn.assistantMarkdown,
                    order);
        }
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
                    new WorkOrder(orderId, orderStatus, currentNote(false, orderStatus)));
        }
        if (content.startsWith(CONFIRMED_REPORT)) {
            return new Turn(user, reply, status, active, content.substring(CONFIRMED_REPORT.length()),
                    new WorkOrder(orderId, orderStatus, currentNote(true, orderStatus)));
        }
        return new Turn(user, reply, status, active, null, new WorkOrder(orderId, orderStatus, content));
    }

    // The stored wrapper records the stage when the report arrived; the card note
    // must describe the order's current status (Issue #455), not that past stage.
    private static String currentNote(boolean confirmed, String orderStatus) {
        if ("已完成".equals(orderStatus)) return "成果已核对，业务审核已通过。";
        if ("待审核".equals(orderStatus)) return "成果已核对，等待业务审核。";
        if (!confirmed && (orderStatus == null || "待核对".equals(orderStatus))) {
            return "已收到 Vika 回报，工单送达仍待核对。";
        }
        if (orderStatus == null) return "成果已核对，等待业务审核。";
        return (confirmed ? "成果已核对" : "已收到 Vika 回报") + "，工单当前状态：" + orderStatus + "。";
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
