package com.auv.dep.mapper;

import com.auv.dep.entity.AgentTaskContext;
import org.apache.ibatis.annotations.Param;

public interface AgentTaskContextMapper {
    AgentTaskContext findByTaskId(Integer taskId);
    int insert(AgentTaskContext context);
    int deleteByTaskId(Integer taskId);
    /** 删除员工时清理其全部执行快照（Issue #51），不留指向已删员工的孤儿行 */
    int deleteByEmployeeId(Integer employeeId);
    /** 某员工的执行快照行数（删除守卫/验收用） */
    int countByEmployeeId(Integer employeeId);
    /**
     * 某智能体今日已分配任务数（每日上限依据）：以执行上下文快照生成时间为准，
     * 无快照的老任务以任务创建时间近似。excludeTaskId 用于校验时排除任务自身。
     */
    int countTodayAssignments(@Param("employeeId") Integer employeeId,
                              @Param("excludeTaskId") Integer excludeTaskId);
}
