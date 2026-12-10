package com.auv.dep.service.impl;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.mapper.ScoreRuleMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.vo.EmployeePerfVO;
import com.auv.dep.vo.RankingVO;
import com.ql.util.express.DefaultContext;
import com.ql.util.express.ExpressRunner;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/**
 * 绩效查询、规则管理与结算（Issue #6）。
 *
 * 结算口径（五维原始分，全部由任务记录自动生成，保证可解释、可复算）：
 * 1. 质量 quality   = max(40, 100 − 打回次数 × 15)：交付被打回说明质量不达标，每打回一次扣 15 分；
 * 2. 效率 efficiency = 以截止时间为准：准时/提前完成 92 分起，提前每满 24 小时 +2（上限 98）；
 *                      逾期每满 24 小时 −8（下限 45）；无截止时间时取中性 85；
 * 3. 业务 business  = 主管审核通过时在状态流转接口给出的 businessScore（任务的业务价值与结果），缺省 85；
 * 4. 合规 compliance = max(50, 100 − 转交次数 × 10)：频繁转交视为流程异常，每转交一次扣 10 分；
 * 5. 成本 cost       = 按执行步骤数估算 token/算力消耗：98 − max(0, 步骤数 − 3) × 4， clamp 到 [50, 98]，
 *                      步骤越少成本越低、得分越高。
 *
 * 综合分用 QLExpress 执行 score_rule 表中保存的公式（变量 quality/efficiency/business/compliance/cost
 * 与权重 wq/we/wb/wc/wo），运营改权重或公式后下一次结算即生效；历史记录不回改。
 * QLExpress 执行异常时退化为 Java 内按权重归一化计算，并打 warn 日志。
 */
@Service
public class PerformanceServiceImpl implements PerformanceService {

    private static final Logger log = LoggerFactory.getLogger(PerformanceServiceImpl.class);

    @Autowired
    private PerformanceRecordMapper performanceRecordMapper;

    @Autowired
    private ScoreRuleMapper scoreRuleMapper;

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private TaskMapper taskMapper;

    @Autowired
    private TaskStepMapper taskStepMapper;

    @Override
    public List<RankingVO> ranking(Integer spaceId) {
        return performanceRecordMapper.findRanking(spaceId);
    }

    @Override
    public EmployeePerfVO employeePerf(Integer spaceId, Integer employeeId) {
        EmployeePerfVO vo = new EmployeePerfVO();
        com.auv.dep.entity.DigitalEmployee employee = employeeMapper.findById(employeeId);
        if (employee == null || !spaceId.equals(employee.getSpaceId())) {
            // 不存在与不属于本空间不区分：返回空聚合，不带出他人绩效（Issue #64）
            vo.setEmployee(null);
            vo.setLatest(null);
            vo.setTrend(new ArrayList<>());
            return vo;
        }
        vo.setEmployee(employee);
        // 绩效记录按空间过滤（Issue #64）：同一员工在旧共享库时代可能留有随其他
        // 空间任务归属的记录，只取本空间记录，避免把他人空间的绩效带进本空间视图
        List<PerformanceRecord> ownRecords = new ArrayList<>();
        for (PerformanceRecord r : performanceRecordMapper.findByEmployeeId(employeeId)) {
            if (spaceId.equals(r.getSpaceId())) {
                ownRecords.add(r);
            }
        }
        vo.setLatest(ownRecords.isEmpty() ? null : ownRecords.get(ownRecords.size() - 1));
        List<Double> trend = new ArrayList<>();
        for (PerformanceRecord r : ownRecords) {
            trend.add(r.getTotalScore());
        }
        vo.setTrend(trend);
        return vo;
    }

    @Override
    @Transactional
    public ScoreRule getRule(Integer spaceId) {
        ScoreRule rule = scoreRuleMapper.findBySpace(spaceId);
        if (rule != null) {
            return rule;
        }
        // 新空间尚无规则：按种子默认权重与公式创建本空间的一行（Issue #64）
        ScoreRule created = new ScoreRule();
        created.setSpaceId(spaceId);
        created.setWeightQuality(35);
        created.setWeightEfficiency(20);
        created.setWeightBusiness(20);
        created.setWeightCompliance(15);
        created.setWeightCost(10);
        created.setFormula("(quality*wq + efficiency*we + business*wb + compliance*wc + cost*wo) / (wq + we + wb + wc + wo)");
        scoreRuleMapper.insert(created);
        return scoreRuleMapper.findBySpace(spaceId);
    }

    @Override
    @Transactional
    public boolean updateRule(Integer spaceId, ScoreRule rule) {
        ScoreRule current = scoreRuleMapper.findBySpace(spaceId);
        if (current == null) {
            return false;
        }
        // 空配置更新（Issue #313）：五项权重与公式全未提供时只会碰 update_time，
        // 不得报保存成功；部分更新（只提交实际变更）不受影响。
        if (rule.getWeightQuality() == null && rule.getWeightEfficiency() == null
                && rule.getWeightBusiness() == null && rule.getWeightCompliance() == null
                && rule.getWeightCost() == null
                && (rule.getFormula() == null || rule.getFormula().trim().isEmpty())) {
            throw new IllegalArgumentException("没有可保存的规则变更：权重尚未加载或未做任何修改");
        }
        validateRule(rule, current);
        rule.setId(current.getId());
        return scoreRuleMapper.update(rule) > 0;
    }

    /**
     * 保存前校验（Issue #54）：此前权重可负/全零、公式不试算都能落库，
     * 错误要到下一次结算才暴露且只静默降级，改规则的人当下得不到反馈。
     * 口径：以「生效值」校验——字段未提供（null）时按当前已存值、再按 calcTotal 的默认值兜底；
     * 权重须全部非负且总和大于 0；公式须用一组样例五维分真实试算一次，
     * 先校验受限算术语法，执行失败或结果非有限 0–100 数字即拒绝保存。
     * 结算侧 calcTotal 的静默降级保留作兜底，不在此改动。
     */
    private void validateRule(ScoreRule rule, ScoreRule current) {
        int wq = effectiveWeight(rule.getWeightQuality(), current.getWeightQuality(), 35);
        int we = effectiveWeight(rule.getWeightEfficiency(), current.getWeightEfficiency(), 20);
        int wb = effectiveWeight(rule.getWeightBusiness(), current.getWeightBusiness(), 20);
        int wc = effectiveWeight(rule.getWeightCompliance(), current.getWeightCompliance(), 15);
        int wo = effectiveWeight(rule.getWeightCost(), current.getWeightCost(), 10);
        String[] names = {"质量", "效率", "业务结果", "合规", "成本"};
        int[] weights = {wq, we, wb, wc, wo};
        long sum = 0;
        for (int i = 0; i < weights.length; i++) {
            if (weights[i] < 0) {
                throw new IllegalArgumentException("权重不能为负数：" + names[i] + "权重=" + weights[i]);
            }
            if (weights[i] > 100) throw new IllegalArgumentException("单项权重不得超过 100");
            sum += weights[i];
        }
        if (sum <= 0) {
            throw new IllegalArgumentException("五维权重总和必须大于 0，当前总和=" + sum);
        }
        String formula = rule.getFormula() != null && !rule.getFormula().trim().isEmpty()
                ? rule.getFormula()
                : (current.getFormula() != null && !current.getFormula().trim().isEmpty()
                        ? current.getFormula()
                        : "(quality * wq + efficiency * we + business * wb + compliance * wc + cost * wo) / (wq + we + wb + wc + wo)");
        validateArithmeticFormula(formula);
        try {
            ExpressRunner runner = new ExpressRunner();
            DefaultContext<String, Object> context = new DefaultContext<String, Object>();
            context.put("quality", 90.0);
            context.put("efficiency", 80.0);
            context.put("business", 85.0);
            context.put("compliance", 95.0);
            context.put("cost", 70.0);
            context.put("wq", (double) wq);
            context.put("we", (double) we);
            context.put("wb", (double) wb);
            context.put("wc", (double) wc);
            context.put("wo", (double) wo);
            Object result = runner.execute(formula, context, null, true, false);
            if (!validScore(result)) {
                throw new IllegalArgumentException("公式试算结果须为 0–100 的有限数字");
            }
        } catch (Exception e) {
            throw new IllegalArgumentException("公式试算失败：结果须为 0–100 的有限数字，请检查公式");
        }
    }

    // Restrict user input to a small arithmetic grammar before QLExpress
    // sees it, including legacy stored formulas at settlement time.
    private static void validateArithmeticFormula(String formula) {
        if (formula == null || formula.length() > 512)
            throw new IllegalArgumentException("公式试算失败：公式长度超限");
        java.util.Set<String> names = new java.util.HashSet<>(java.util.Arrays.asList(
                "quality", "efficiency", "business", "compliance", "cost",
                "wq", "we", "wb", "wc", "wo"));
        java.util.regex.Pattern token = java.util.regex.Pattern.compile(
                "[A-Za-z][A-Za-z0-9]*|[0-9]{1,9}(?:\\.[0-9]{1,9})?|[()+*/-]|[ \\t\\r\\n]+");
        java.util.regex.Matcher matcher = token.matcher(formula);
        int pos = 0, depth = 0, count = 0;
        boolean needOperand = true;
        while (pos < formula.length()) {
            matcher.region(pos, formula.length());
            if (!matcher.lookingAt()) throw new IllegalArgumentException("公式试算失败：不允许的字符");
            String part = matcher.group();
            pos = matcher.end();
            if (part.trim().isEmpty()) continue;
            if (++count > 128) throw new IllegalArgumentException("公式试算失败：公式复杂度超限");
            if (needOperand) {
                if ("(".equals(part)) {
                    if (++depth > 16) throw new IllegalArgumentException("公式试算失败：括号层级超限");
                } else if (names.contains(part) || Character.isDigit(part.charAt(0))) {
                    needOperand = false;
                } else {
                    throw new IllegalArgumentException("公式试算失败：只允许五维变量、权重、数字及四则运算");
                }
            } else if (")".equals(part) && depth > 0) {
                depth--;
            } else if (part.length() == 1 && "+-*/".contains(part)) {
                needOperand = true;
            } else {
                throw new IllegalArgumentException("公式试算失败：运算符或括号错误");
            }
        }
        if (needOperand || depth != 0) throw new IllegalArgumentException("公式试算失败：表达式不完整");
    }

    private static boolean validScore(Object result) {
        if (!(result instanceof Number)) return false;
        double score = ((Number) result).doubleValue();
        return Double.isFinite(score) && score >= 0 && score <= 100;
    }

    private int effectiveWeight(Integer provided, Integer current, int defaultValue) {
        if (provided != null) {
            return provided;
        }
        if (current != null) {
            return current;
        }
        return defaultValue;
    }

    @Override
    public PerformanceRecord recordOfTask(Integer taskId) {
        return performanceRecordMapper.findByTaskId(taskId);
    }

    @Override
    public void settle(Task task, Double businessScore) {
        if (task == null || task.getAssigneeId() == null) {
            log.warn("绩效结算跳过：任务或执行人为空 task={}", task);
            return;
        }
        // —— 五维原始分（口径见类注释） ——
        int reject = task.getRejectCount() == null ? 0 : task.getRejectCount();
        double quality = Math.max(40, 100 - reject * 15);

        double efficiency = calcEfficiency(task);

        double business = businessScore == null ? 85 : clamp(businessScore, 0, 100);

        int transfer = task.getTransferCount() == null ? 0 : task.getTransferCount();
        double compliance = Math.max(50, 100 - transfer * 10);

        int stepCount = taskStepMapper.findByTaskId(task.getId()).size();
        double cost = clamp(98 - Math.max(0, stepCount - 3) * 4.0, 50, 98);

        // —— 综合分：QLExpress 执行规则表中的公式 ——
        // 结算用任务所属空间的规则（Issue #64）
        ScoreRule rule = scoreRuleMapper.findBySpace(task.getSpaceId());
        double total = calcTotal(rule, quality, efficiency, business, compliance, cost);
        total = Math.round(total * 10.0) / 10.0;

        // —— 落库：绩效记录 + 任务回填得分 + 员工累计统计刷新（Router 派单会读 avgScore） ——
        PerformanceRecord record = new PerformanceRecord();
        record.setSpaceId(task.getSpaceId());
        record.setEmployeeId(task.getAssigneeId());
        record.setTaskId(task.getId());
        record.setQualityScore(quality);
        record.setEfficiencyScore(efficiency);
        record.setBusinessScore(business);
        record.setComplianceScore(compliance);
        record.setCostScore(cost);
        record.setTotalScore(total);
        record.setCreateTime(new Date());
        performanceRecordMapper.insert(record);

        task.setScore(total);
        taskMapper.update(task);
        employeeMapper.refreshStats(task.getAssigneeId());

        log.info("绩效结算完成：taskId={}, employeeId={}, 五维[质量{} 效率{} 业务{} 合规{} 成本{}], 综合分={}",
                task.getId(), task.getAssigneeId(), quality, efficiency, business, compliance, cost, total);
    }

    /** 效率分：完成时间与截止时间比较，提前加分、逾期扣分（口径见类注释）。 */
    private double calcEfficiency(Task task) {
        Date finish = task.getFinishTime();
        Date deadline = task.getDeadline();
        if (finish == null || deadline == null) {
            return 85;
        }
        long diffMs = deadline.getTime() - finish.getTime();
        double days = diffMs / 86400000.0;
        if (days >= 0) {
            // 准时或提前：92 起，提前每满 1 天 +2，上限 98
            return Math.min(98, 92 + Math.floor(days) * 2);
        }
        // 逾期：每满 1 天 −8（不足 1 天按 1 天计），下限 45
        return Math.max(45, 92 - Math.ceil(-days) * 8);
    }

    /** 用 QLExpress 执行规则公式；异常时退化为 Java 加权归一化（公式与权重仍以规则表为准）。 */
    private double calcTotal(ScoreRule rule, double quality, double efficiency,
                             double business, double compliance, double cost) {
        double wq = 35, we = 20, wb = 20, wc = 15, wo = 10;
        String formula = "(quality * wq + efficiency * we + business * wb + compliance * wc + cost * wo) / (wq + we + wb + wc + wo)";
        if (rule != null) {
            if (rule.getWeightQuality() != null) wq = rule.getWeightQuality();
            if (rule.getWeightEfficiency() != null) we = rule.getWeightEfficiency();
            if (rule.getWeightBusiness() != null) wb = rule.getWeightBusiness();
            if (rule.getWeightCompliance() != null) wc = rule.getWeightCompliance();
            if (rule.getWeightCost() != null) wo = rule.getWeightCost();
            if (rule.getFormula() != null && !rule.getFormula().trim().isEmpty()) {
                formula = rule.getFormula();
            }
        }
        try {
            validateArithmeticFormula(formula);
            ExpressRunner runner = new ExpressRunner();
            DefaultContext<String, Object> context = new DefaultContext<String, Object>();
            context.put("quality", quality);
            context.put("efficiency", efficiency);
            context.put("business", business);
            context.put("compliance", compliance);
            context.put("cost", cost);
            context.put("wq", wq);
            context.put("we", we);
            context.put("wb", wb);
            context.put("wc", wc);
            context.put("wo", wo);
            Object result = runner.execute(formula, context, null, true, false);
            if (validScore(result)) {
                return ((Number) result).doubleValue();
            }
            log.warn("QLExpress 公式结果非数字：{}，退化为 Java 计算", result);
        } catch (Exception e) {
            log.warn("QLExpress 公式不可用，退化为 Java 加权计算");
        }
        double wsum = wq + we + wb + wc + wo;
        if (wsum == 0) {
            return 0;
        }
        return (quality * wq + efficiency * we + business * wb + compliance * wc + cost * wo) / wsum;
    }

    private double clamp(double v, double min, double max) {
        return Math.max(min, Math.min(max, v));
    }
}
