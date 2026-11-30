package com.auv.dep.service.impl;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.mapper.ScoreRuleMapper;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.vo.EmployeePerfVO;
import com.auv.dep.vo.RankingVO;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;

/**
 * 绩效查询与规则管理。
 * 结算（settle）的五维原始分生成与 QLExpress 公式计算在 Issue #6 实现；
 * 本类先提供排行榜、个人绩效与规则读写，settle 暂只记录日志、不写记录。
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

    @Override
    public List<RankingVO> ranking() {
        return performanceRecordMapper.findRanking();
    }

    @Override
    public EmployeePerfVO employeePerf(Integer employeeId) {
        EmployeePerfVO vo = new EmployeePerfVO();
        vo.setEmployee(employeeMapper.findById(employeeId));
        vo.setLatest(performanceRecordMapper.findLatestByEmployeeId(employeeId));
        List<Double> trend = new ArrayList<>();
        for (PerformanceRecord r : performanceRecordMapper.findByEmployeeId(employeeId)) {
            trend.add(r.getTotalScore());
        }
        vo.setTrend(trend);
        return vo;
    }

    @Override
    public ScoreRule getRule() {
        return scoreRuleMapper.findCurrent();
    }

    @Override
    @Transactional
    public boolean updateRule(ScoreRule rule) {
        ScoreRule current = scoreRuleMapper.findCurrent();
        if (current == null) {
            return false;
        }
        rule.setId(current.getId());
        return scoreRuleMapper.update(rule) > 0;
    }

    @Override
    public PerformanceRecord recordOfTask(Integer taskId) {
        return performanceRecordMapper.findByTaskId(taskId);
    }

    @Override
    public void settle(Task task, Double businessScore) {
        // TODO Issue #6：按五维规则生成原始分并用 QLExpress 执行 score_rule 公式结算
        log.info("绩效结算待接入（Issue #6）：taskId={}, businessScore={}", task.getId(), businessScore);
    }
}
