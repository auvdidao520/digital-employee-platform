package com.auv.dep.service;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.Task;
import com.auv.dep.vo.EmployeePerfVO;
import com.auv.dep.vo.RankingVO;

import java.util.List;

public interface PerformanceService {
    /** 排行榜：仅当前空间（Issue #64） */
    List<RankingVO> ranking(Integer spaceId);
    /** 某任务的结算记录（详情页展示本单绩效），未结算返回 null */
    PerformanceRecord recordOfTask(Integer taskId);
    /** 员工绩效：员工不属于该空间时返回空聚合（employee 为 null，Issue #64） */
    EmployeePerfVO employeePerf(Integer spaceId, Integer employeeId);
    /** 当前空间的评分规则：该空间尚无规则时按默认权重/公式创建（Issue #64） */
    ScoreRule getRule(Integer spaceId);
    boolean updateRule(Integer spaceId, ScoreRule rule);
    /**
     * 任务验收结算：由 TaskService 在状态流转到「审核通过」时调用。
     * 五维原始分生成与 QLExpress 公式结算在 Issue #6 实现，本接口先行定义。
     */
    void settle(Task task, Double businessScore);
}
