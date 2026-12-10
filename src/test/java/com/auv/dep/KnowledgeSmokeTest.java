package com.auv.dep;

import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.service.KnowledgeService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 知识库冒烟（总纲 #32 PR-C）：种子口径、分类筛选与关键词搜索、手动新增、
 * 已完成任务沉淀（来源字段齐全）、未完成任务沉淀被拒绝。
 * 每个测试类使用独立临时数据库，关闭上下文后由 JUnit 清理。
 */
public class KnowledgeSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static KnowledgeService knowledgeService;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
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
        List<KnowledgeEntry> all = knowledgeService.list(1, null, null);
        assertTrue("种子应至少 5 条", all.size() >= 5);
        assertTrue(knowledgeService.categories(1).contains("编码规范"));
        List<KnowledgeEntry> bugs = knowledgeService.list(1, "常见 Bug 模式", null);
        assertEquals(1, bugs.size());
        assertEquals("任务沉淀", bugs.get(0).getSourceType());
        assertEquals("小新", bugs.get(0).getSourceEmployeeName());
        List<KnowledgeEntry> kw = knowledgeService.list(1, null, "幂等");
        assertEquals(1, kw.size());
        List<KnowledgeEntry> vika = knowledgeService.list(1, null, "P0");
        assertEquals(1, vika.size());
        assertEquals("Vika 回流", vika.get(0).getSourceType());
    }

    @Test
    public void manualCreate() {
        KnowledgeEntry e = new KnowledgeEntry();
        e.setTitle("测试新增条目");
        e.setCategory("接口约定");
        e.setContent("正文内容");
        int before = knowledgeService.list(1, null, null).size();
        KnowledgeEntry saved = knowledgeService.createManual(1, e);
        assertNotNull(saved.getId());
        assertEquals("手动", saved.getSourceType());
        assertEquals(before + 1, knowledgeService.list(1, null, null).size());
    }


    @Test
    public void searchTreatsUserTextAsLiteralSubstring() {
        String category = "临时检索回归";
        for (String title : new String[]{"report ! 100% done", "report ! 100x done", "file_name", "file-name"}) {
            KnowledgeEntry entry = new KnowledgeEntry();
            entry.setTitle(title);
            entry.setCategory(category);
            entry.setContent("普通正文");
            knowledgeService.createManual(1, entry);
        }
        List<KnowledgeEntry> percent = knowledgeService.list(1, category, "100%");
        assertEquals(1, percent.size());
        assertEquals("report ! 100% done", percent.get(0).getTitle());
        List<KnowledgeEntry> underscore = knowledgeService.list(1, category, "file_name");
        assertEquals(1, underscore.size());
        assertEquals("file_name", underscore.get(0).getTitle());
        assertEquals(2, knowledgeService.list(1, category, "report !").size());
    }

    @Test
    public void depositFromCompletedTask() {
        KnowledgeEntry saved = knowledgeService.depositFromTask(1, 104, null, null);
        assertEquals("任务沉淀", saved.getSourceType());
        assertEquals(Integer.valueOf(104), saved.getSourceTaskId());
        assertEquals("小惟", saved.getSourceEmployeeName());
        assertEquals("复盘经验", saved.getCategory());
        assertTrue(saved.getContent().contains("产出"));
    }

    @Test
    public void depositFromUnfinishedTaskRejected() {
        try {
            knowledgeService.depositFromTask(1, 101, null, null);
            fail("执行中的任务不应允许沉淀");
        } catch (IllegalArgumentException expected) {
            assertTrue(expected.getMessage().contains("已完成"));
        }
    }
}
