package com.auv.dep;

import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.service.KnowledgeService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.rules.TemporaryFolder;
import org.junit.Test;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * 工单沉淀查重回归（#269）：同一次沉淀连点/重试不追加完全相同的条目，
 * 换分类仍新建。独立临时数据库，避免沉淀内容污染 KnowledgeSmokeTest
 * 的种子关键词计数（该类与本类各自隔离）。
 */
public class KnowledgeDepositDedupeTest {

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
    public void depositSameTaskTwiceDoesNotDuplicate() {
        String title = "沉淀查重回归标题";
        String category = "沉淀查重回归";
        KnowledgeEntry first = knowledgeService.depositFromTask(1, 104, title, category);
        KnowledgeEntry second = knowledgeService.depositFromTask(1, 104, title, category);
        assertEquals(first.getId(), second.getId());
        assertEquals(1, knowledgeService.list(1, category, null).size());

        KnowledgeEntry otherCategory = knowledgeService.depositFromTask(1, 104, title, category + "-另一分类");
        assertTrue(!first.getId().equals(otherCategory.getId()));
        assertEquals(1, knowledgeService.list(1, category + "-另一分类", null).size());
    }
}
