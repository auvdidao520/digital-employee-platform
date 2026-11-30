package com.auv.dep.mapper;

import com.auv.dep.entity.AgentTaskContext;
import org.apache.ibatis.annotations.Param;

public interface AgentTaskContextMapper {
    AgentTaskContext findByTaskId(Integer taskId);
    int insert(AgentTaskContext context);
    int deleteByTaskId(Integer taskId);
    /** 某员工的执行快照行数（归档守卫/验收用）。快照是分配与配置历史审计证据
     * （Issue #40），员工归档（软删除）后仍保留，不提供按员工删除快照的入口 */
    int countByEmployeeId(Integer employeeId);
    /**
     * 某智能体今日已分配任务数（每日上限依据）：以执行上下文快照生成时间为准，
     * 无快照的老任务以任务创建时间近似。excludeTaskId 用于校验时排除任务自身。
     */
    int countTodayAssignments(@Param("employeeId") Integer employeeId,
                              @Param("excludeTaskId") Integer excludeTaskId);
}
