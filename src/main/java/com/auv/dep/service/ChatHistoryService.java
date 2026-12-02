package com.auv.dep.service;

import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.Task;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;

import javax.sql.DataSource;
import java.util.List;
import java.util.UUID;

@Service
public class ChatHistoryService {
    private static final RowMapper<Turn> READ_TURN = (row, index) -> new Turn(
            row.getString("user_message"), row.getString("reply"), row.getString("status"), row.getBoolean("active"));
    private final JdbcTemplate db;
    private final VikaNativeWorkOrderService work;

    public ChatHistoryService(DataSource dataSource, VikaNativeWorkOrderService work) {
        this.db = new JdbcTemplate(dataSource);
        this.work = work;
    }

    public List<Turn> history(int userId) {
        return db.query("SELECT c.user_message, c.reply, c.status, COALESCE(n.finished=0,0) AS active"
                        + " FROM leader_chat_turn c LEFT JOIN native_vika_order n ON n.chat_request_id=c.request_id"
                        + " WHERE c.user_id=? ORDER BY c.id",
                READ_TURN, userId);
    }

    public String chat(int userId, String text) {
        work.requireReady();
        String requestId = UUID.randomUUID().toString();
        // 先提交用户消息。SQLite 的唯一索引使同一账号的多个标签页只处理一条待回复消息。
        int inserted = db.update("INSERT OR IGNORE INTO leader_chat_turn (request_id, user_id, user_message)"
                + " VALUES (?, ?, ?)", requestId, userId, text);
        if (inserted == 0) {
            throw new TaskStateException("当前对话正在等待回复");
        }
        try {
            Task draft = new Task();
            draft.setTitle(text.codePoints().limit(48).collect(StringBuilder::new,
                    StringBuilder::appendCodePoint, StringBuilder::append).toString());
            draft.setContent(text);
            draft.setPriority("中");
            Task created = work.enqueue(draft, userId, requestId);
            return work.heading(created.getId()) + "已登记，等待数字领导派工。";
        } catch (RuntimeException e) {
            db.update("UPDATE leader_chat_turn SET status='failed', reply=? WHERE request_id=? AND status='pending'",
                    "工单登记失败，请重试", requestId);
            throw e;
        }
    }

    public static class Turn {
        public final String user;
        public final String assistant;
        public final String status;
        public final boolean active;

        private Turn(String user, String assistant, String status, boolean active) {
            this.user = user;
            this.assistant = assistant;
            this.status = status;
            this.active = active;
        }
    }
}
