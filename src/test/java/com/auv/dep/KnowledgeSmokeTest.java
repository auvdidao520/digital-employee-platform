package com.auv.dep;

import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.service.KnowledgeService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.io.File;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 知识库冒烟（总纲 #32 PR-C）：种子口径、分类筛选与关键词搜索、手动新增、
 * 已完成任务沉淀（来源字段齐全）、未完成任务沉淀被拒绝。
 * 注意：会删除并重建项目根目录下 data/dep.db（与既有冒烟测试一致）。
 */
public class KnowledgeSmokeTest {

    private static ClassPathXmlApplicationContext ctx;
    private static KnowledgeService knowledgeService;

    @BeforeClass
    public static void startFresh() {
        String[] suffixes = {"", "-journal", "-wal", "-shm"};
        for (String s : suffixes) {
            File f = new File("data/dep.db" + s);
            if (f.exists() && !f.delete()) {
                throw new IllegalStateException("无法删除旧数据文件：" + f);
            }
        }
        ctx = new ClassPathXmlApplicationContext("spring.xml");
        knowledgeService = ctx.getBean(KnowledgeService.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    public void seedAndFilters() {
        List<KnowledgeEntry> all = knowledgeService.list(null, null);
        assertTrue("种子应至少 5 条", all.size() >= 5);
        assertTrue(knowledgeService.categories().contains("编码规范"));
        List<KnowledgeEntry> bugs = knowledgeService.list("常见 Bug 模式", null);
        assertEquals(1, bugs.size());
        assertEquals("任务沉淀", bugs.get(0).getSourceType());
        assertEquals("小新", bugs.get(0).getSourceEmployeeName());
        List<KnowledgeEntry> kw = knowledgeService.list(null, "幂等");
        assertEquals(1, kw.size());
        List<KnowledgeEntry> vika = knowledgeService.list(null, "P0");
        assertEquals(1, vika.size());
        assertEquals("Vika 回流", vika.get(0).getSourceType());
    }

    @Test
    public void manualCreate() {
        KnowledgeEntry e = new KnowledgeEntry();
        e.setTitle("测试新增条目");
        e.setCategory("接口约定");
        e.setContent("正文内容");
        int before = knowledgeService.list(null, null).size();
        KnowledgeEntry saved = knowledgeService.createManual(e);
        assertNotNull(saved.getId());
        assertEquals("手动", saved.getSourceType());
        assertEquals(before + 1, knowledgeService.list(null, null).size());
    }

    @Test
    public void depositFromCompletedTask() {
        KnowledgeEntry saved = knowledgeService.depositFromTask(104, null, null);
        assertEquals("任务沉淀", saved.getSourceType());
        assertEquals(Integer.valueOf(104), saved.getSourceTaskId());
        assertEquals("小惟", saved.getSourceEmployeeName());
        assertEquals("复盘经验", saved.getCategory());
        assertTrue(saved.getContent().contains("产出"));
    }

    @Test
    public void depositFromUnfinishedTaskRejected() {
        try {
            knowledgeService.depositFromTask(101, null, null);
            fail("执行中的任务不应允许沉淀");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("已完成"));
        }
    }
}
