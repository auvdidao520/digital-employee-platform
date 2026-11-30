package com.auv.dep.service;

import com.auv.dep.entity.KnowledgeEntry;

import java.util.List;

/** 知识库（总纲 #32 PR-C）：条目管理与任务沉淀 */
public interface KnowledgeService {
    List<KnowledgeEntry> list(String category, String keyword);
    KnowledgeEntry get(Integer id);
    List<String> categories();
    /** 手动新增（来源=手动） */
    KnowledgeEntry createManual(KnowledgeEntry entry);
    /**
     * 任务沉淀：把已完成任务的产出写成知识条目（来源=任务沉淀）。
     * title/category 可为空，分别取任务标题与「复盘经验」。
     */
    KnowledgeEntry depositFromTask(Integer taskId, String title, String category);
}
