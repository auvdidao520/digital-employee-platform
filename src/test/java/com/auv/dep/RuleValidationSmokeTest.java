package com.auv.dep;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.TaskService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * 评分规则保存前校验冒烟（Issue #54）：真实 Spring + MyBatis + SQLite 链路——
 * 1. 负权重、全零权重在保存关口被拒且不落库；
 * 2. 语法错误 / 引用未知变量的公式试算失败被拒，并带回具体错误信息；
 * 3. 合法规则保存后，下一次结算按新公式生效（结算侧静默降级兜底保持不变）。
 */
public class RuleValidationSmokeTest {
    private static final int SEED_SPACE = 1;

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static PerformanceService performanceService;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        performanceService = ctx.getBean(PerformanceService.class);
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    private static ScoreRule baseRule() {
        ScoreRule rule = new ScoreRule();
        rule.setWeightQuality(35);
        rule.setWeightEfficiency(20);
        rule.setWeightBusiness(20);
        rule.setWeightCompliance(15);
        rule.setWeightCost(10);
        rule.setFormula("(quality * wq + efficiency * we + business * wb + compliance * wc + cost * wo) / (wq + we + wb + wc + wo)");
        return rule;
    }

    private static void expectReject(ScoreRule rule, String... messageParts) {
        try {
            performanceService.updateRule(SEED_SPACE, rule);
            fail("非法规则应被拒绝保存");
        } catch (IllegalArgumentException e) {
            boolean matched = false;
            for (String part : messageParts) {
                if (e.getMessage() != null && e.getMessage().contains(part)) {
                    matched = true;
                    break;
                }
            }
            assertTrue("拒绝原因应含 " + String.join("/", messageParts) + " 之一，实际：" + e.getMessage(),
                    matched);
        }
    }

    @Test
    public void negativeWeightRejectedAndNotSaved() {
        ScoreRule before = performanceService.getRule(SEED_SPACE);
        ScoreRule rule = baseRule();
        rule.setWeightQuality(-5);
        expectReject(rule, "权重不能为负数");
        ScoreRule after = performanceService.getRule(SEED_SPACE);
        assertEquals("被拒后库中权重不应变化", before.getWeightQuality(), after.getWeightQuality());
        assertEquals(before.getFormula(), after.getFormula());
    }

    @Test
    public void allZeroWeightsRejected() {
        ScoreRule rule = baseRule();
        rule.setWeightQuality(0);
        rule.setWeightEfficiency(0);
        rule.setWeightBusiness(0);
        rule.setWeightCompliance(0);
        rule.setWeightCost(0);
        expectReject(rule, "总和必须大于 0");
    }

    @Test
    public void syntaxErrorFormulaRejectedWithDetail() {
        ScoreRule rule = baseRule();
        rule.setFormula("quality * * 2");
        expectReject(rule, "公式试算失败");
    }

    @Test
    public void unknownVariableFormulaRejectedWithDetail() {
        ScoreRule rule = baseRule();
        rule.setFormula("quality + unknownVar");
        // QLExpress 对未知变量取 null：或试算抛错，或走字符串拼接得到非数字结果，两条拒绝路径均可
        expectReject(rule, "公式试算失败", "不是数字");
    }

    @Test
    public void nonNumericFormulaRejected() {
        ScoreRule rule = baseRule();
        rule.setFormula("\"abc\"");
        expectReject(rule, "公式试算失败");
    }

    @Test
    public void unsafeAndOutOfRangeFormulasRejected() {
        for (String formula : new String[]{"quality.toString()", "quality = 1",
                "while (1) { 1; }", "quality / 0", "101", "quality + 999"}) {
            ScoreRule rule = baseRule();
            rule.setFormula(formula);
            expectReject(rule, "公式试算失败");
        }
        ScoreRule huge = baseRule();
        huge.setWeightQuality(Integer.MAX_VALUE);
        expectReject(huge, "权重不得超过");
    }

    @Test
    public void validRuleSavedAndAppliesToNextSettle() {
        ScoreRule rule = baseRule();
        // 改成五维简单平均：若新规则生效，任务 102 结算综合分应等于五维均值而非默认加权
        rule.setFormula("(quality + efficiency + business + compliance + cost) / 5");
        assertTrue("合法规则应保存成功", performanceService.updateRule(SEED_SPACE, rule));
        assertEquals("(quality + efficiency + business + compliance + cost) / 5",
                performanceService.getRule(SEED_SPACE).getFormula());

        TaskService taskService = ctx.getBean(TaskService.class);
        taskService.changeStatus(SEED_SPACE, 102, "审核通过", 90.0, null, null);
        PerformanceRecord record = performanceService.recordOfTask(102);
        assertNotNull(record);
        double expected = (record.getQualityScore() + record.getEfficiencyScore()
                + record.getBusinessScore() + record.getComplianceScore()
                + record.getCostScore()) / 5;
        assertEquals("结算应按新公式（五维均值）生效", expected, record.getTotalScore(), 0.01);
    }
}
