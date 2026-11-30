package com.auv.dep.service;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.Task;
import com.auv.dep.vo.EmployeePerfVO;
import com.auv.dep.vo.RankingVO;

import java.util.List;

public interface PerformanceService {
    List<RankingVO> ranking();
    /** 某任务的结算记录（详情页展示本单绩效），未结算返回 null */
    PerformanceRecord recordOfTask(Integer taskId);
    EmployeePerfVO employeePerf(Integer employeeId);
    ScoreRule getRule();
    boolean updateRule(ScoreRule rule);
    /**
     * 任务验收结算：由 TaskService 在状态流转到「审核通过」时调用。
     * 五维原始分生成与 QLExpress 公式结算在 Issue #6 实现，本接口先行定义。
     */
    void settle(Task task, Double businessScore);
}
