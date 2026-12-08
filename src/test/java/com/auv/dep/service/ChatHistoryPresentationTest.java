package com.auv.dep.service;

import org.junit.Test;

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
        assertFalse(turn.active);
    }

    @Test public void statusOnlyDoesNotInventAReply() {
        ChatHistoryService.Turn turn = ChatHistoryService.present("提问", HEADING + "已登记", "complete", true, 42, "执行中", HEADING);
        assertEquals("已登记", turn.workOrder.note);
        assertNull(turn.assistantMarkdown);
    }

    @Test public void preservesLegacyOrUnboundContent() {
        ChatHistoryService.Turn legacy = ChatHistoryService.present("提问", "**原样**", "complete", false, 42, "执行中", HEADING);
        assertEquals("**原样**", legacy.assistantMarkdown);
        assertNull(legacy.workOrder);
        assertNull(ChatHistoryService.present("提问", HEADING + NATIVE, "complete", false, 0, null, null).workOrder);
        assertNull(ChatHistoryService.present("提问", HEADING + NATIVE, "failed", false, 42, "失败", HEADING).workOrder);
    }
}
