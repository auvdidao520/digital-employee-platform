package com.auv.dep.service;

import org.junit.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

import java.util.List;

import static org.junit.Assert.*;

public class ChatHistoryPresentationTest {
    private static final String HEADING = "**[工单 #42](task/detail/42)**\n\n";
    private static final String NATIVE = "Vika 原生回报（工单送达仍待核对）\n\n";
    private static final String CONFIRMED = "成果经人工核对，等待业务审核。\n\n";

    @Test public void nativeReportKeepsMarkdownWithoutConfirmingDelivery() {
        String body = "# 结果\n\n- 原文\n\n" + NATIVE + "正文里的同名文字也保留";
        String saved = HEADING + NATIVE + body;
        ChatHistoryService.Turn turn = ChatHistoryService.present("提问", saved, "complete", true, 42, "待核对", HEADING);
        assertEquals(body, turn.assistantMarkdown);
        assertEquals(saved, turn.assistant);
        assertEquals(42, turn.workOrder.id);
        assertEquals("待核对", turn.workOrder.status);
        assertTrue(turn.active);
    }

    @Test public void confirmedReportSeparatesBodyAndStatus() {
        ChatHistoryService.Turn turn = ChatHistoryService.present("提问", HEADING + CONFIRMED + "**结果**", "complete",
                false, 42, "待审核", HEADING);
        assertEquals("**结果**", turn.assistantMarkdown);
        assertEquals("待审核", turn.workOrder.status);
        assertEquals("成果已核对，等待业务审核。", turn.workOrder.note);
        assertFalse(turn.active);
    }

    /** Issue #455：审核通过后卡片说明须与当前状态一致，不得仍提示等待审核；原报告不变。 */
    @Test public void approvedOrderNoteNoLongerSaysWaitingForReview() {
        String saved = HEADING + CONFIRMED + "**结果**";
        ChatHistoryService.Turn turn = ChatHistoryService.present("提问", saved, "complete",
                false, 42, "已完成", HEADING);
        assertEquals("已完成", turn.workOrder.status);
        assertEquals("成果已核对，业务审核已通过。", turn.workOrder.note);
        assertEquals("**结果**", turn.assistantMarkdown);
        assertEquals(saved, turn.assistant);

        ChatHistoryService.Turn nativeDone = ChatHistoryService.present("提问",
                HEADING + NATIVE + "**结果**", "complete", false, 42, "已完成", HEADING);
        assertEquals("成果已核对，业务审核已通过。", nativeDone.workOrder.note);
        ChatHistoryService.Turn nativePending = ChatHistoryService.present("提问",
                HEADING + NATIVE + "**结果**", "complete", true, 42, "待核对", HEADING);
        assertEquals("已收到 Vika 回报，工单送达仍待核对。", nativePending.workOrder.note);
    }

    @Test public void statusOnlyDoesNotInventAReply() {
        ChatHistoryService.Turn turn = ChatHistoryService.present("提问", HEADING + "已登记", "complete", true, 42, "执行中", HEADING);
        assertEquals("已登记", turn.workOrder.note);
        assertNull(turn.assistantMarkdown);
    }

    @Test public void historyReturnsRecentWindowWithoutDeletingOlderTurns() {
        SingleConnectionDataSource dataSource =
                new SingleConnectionDataSource("jdbc:sqlite::memory:", true);
        try {
            JdbcTemplate db = new JdbcTemplate(dataSource);
            db.execute("CREATE TABLE leader_chat_turn (id INTEGER PRIMARY KEY AUTOINCREMENT,"
                    + " request_id TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL,"
                    + " user_message TEXT NOT NULL, reply TEXT, status TEXT NOT NULL)");
            db.execute("CREATE TABLE native_vika_order (platform_task_id INTEGER,"
                    + " chat_request_id TEXT, finished INTEGER NOT NULL DEFAULT 0)");
            db.execute("CREATE TABLE task (id INTEGER PRIMARY KEY, creator_id INTEGER, status TEXT)");
            StringBuilder huge = new StringBuilder();
            for (int i = 0; i < 70_000; i++) huge.append('x');
            for (int i = 1; i <= 105; i++) {
                db.update("INSERT INTO leader_chat_turn(request_id,user_id,user_message,reply,status)"
                                + " VALUES(?,?,?,?,?)",
                        "turn-" + i, 7, "问题" + i, i == 105 ? huge.toString() : "回复" + i, "complete");
            }
            ChatHistoryService service = new ChatHistoryService(dataSource, null);
            List<ChatHistoryService.Turn> history = service.history(7);
            assertEquals(101, history.size());
            assertTrue(history.get(0).assistant.contains("仅显示最近一部分"));
            assertEquals("问题6", history.get(1).user);
            assertEquals("问题105", history.get(100).user);
            assertTrue(history.get(100).assistant.length() < 66_000);
            assertTrue(history.get(100).assistant.contains("仅显示开头"));
            assertEquals(105, db.queryForObject(
                    "SELECT COUNT(*) FROM leader_chat_turn WHERE user_id=7", Integer.class).intValue());
            assertEquals(70_000, db.queryForObject(
                    "SELECT length(reply) FROM leader_chat_turn WHERE request_id='turn-105'",
                    Integer.class).intValue());
        } finally {
            dataSource.destroy();
        }
    }

    @Test public void preservesLegacyOrUnboundContent() {
        ChatHistoryService.Turn legacy = ChatHistoryService.present("提问", "**原样**", "complete", false, 42, "执行中", HEADING);
        assertEquals("**原样**", legacy.assistantMarkdown);
        assertNull(legacy.workOrder);
        assertNull(ChatHistoryService.present("提问", HEADING + NATIVE, "complete", false, 0, null, null).workOrder);
        assertNull(ChatHistoryService.present("提问", HEADING + NATIVE, "failed", false, 42, "失败", HEADING).workOrder);
    }
}
