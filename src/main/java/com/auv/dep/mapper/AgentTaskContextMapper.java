package com.auv.dep.mapper;

import com.auv.dep.entity.AgentTaskContext;
import org.apache.ibatis.annotations.Param;

public interface AgentTaskContextMapper {
    AgentTaskContext findByTaskId(Integer taskId);
    int insert(AgentTaskContext context);
    int deleteByTaskId(Integer taskId);
    /**
     * 某智能体今日已分配任务数（每日上限依据）：以执行上下文快照生成时间为准，
     * 无快照的老任务以任务创建时间近似。excludeTaskId 用于校验时排除任务自身。
     */
    int countTodayAssignments(@Param("employeeId") Integer employeeId,
                              @Param("excludeTaskId") Integer excludeTaskId);
}
