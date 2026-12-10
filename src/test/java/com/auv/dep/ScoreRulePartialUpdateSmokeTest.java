package com.auv.dep;

import com.auv.dep.entity.ScoreRule;
import com.auv.dep.service.PerformanceService;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class ScoreRulePartialUpdateSmokeTest {
    @Rule public final TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();

    @Test
    public void updatingOneWeightKeepsTheOtherSavedWeights() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            PerformanceService performance = ctx.getBean(PerformanceService.class);
            ScoreRule previous = seedCustomRule(performance);
            ScoreRule patch = new ScoreRule();
            patch.setWeightBusiness(32);
            assertTrue(performance.updateRule(1, patch));

            ScoreRule actual = performance.getRule(1);
            assertEquals(Integer.valueOf(32), actual.getWeightBusiness());
            assertEquals(previous.getWeightQuality(), actual.getWeightQuality());
            assertEquals(previous.getWeightEfficiency(), actual.getWeightEfficiency());
            assertEquals(previous.getWeightCompliance(), actual.getWeightCompliance());
            assertEquals(previous.getWeightCost(), actual.getWeightCost());
            assertEquals(previous.getFormula(), actual.getFormula());
        }
    }

    @Test
    public void blankOptionalFormulaDoesNotClearTheFormulaThatWasValidated() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            PerformanceService performance = ctx.getBean(PerformanceService.class);
            ScoreRule previous = seedCustomRule(performance);
            ScoreRule patch = performance.getRule(1);
            patch.setWeightCost(11);
            patch.setFormula("  ");
            assertTrue(performance.updateRule(1, patch));

            ScoreRule actual = performance.getRule(1);
            assertEquals(Integer.valueOf(11), actual.getWeightCost());
            assertEquals(previous.getFormula(), actual.getFormula());
        }
    }

    @Test
    public void emptyUpdateIsRejectedInsteadOfReportingSaved() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            PerformanceService performance = ctx.getBean(PerformanceService.class);
            ScoreRule previous = seedCustomRule(performance);
            try {
                performance.updateRule(1, new ScoreRule());
                org.junit.Assert.fail("空配置更新应被拒绝（Issue #313）");
            } catch (IllegalArgumentException expected) {
                // 拒绝且不落库
            }
            ScoreRule actual = performance.getRule(1);
            assertEquals(previous.getWeightQuality(), actual.getWeightQuality());
            assertEquals(previous.getFormula(), actual.getFormula());
        }
    }

    private ScoreRule seedCustomRule(PerformanceService performance) {
        ScoreRule custom = performance.getRule(1);
        custom.setWeightQuality(67);
        custom.setWeightEfficiency(16);
        custom.setFormula("quality");
        assertTrue(performance.updateRule(1, custom));
        return performance.getRule(1);
    }
}
