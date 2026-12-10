package com.auv.dep.mapper;

import com.auv.dep.entity.AgentTaskContext;

public interface AgentTaskContextMapper {
    AgentTaskContext findByTaskId(Integer taskId);
    int insert(AgentTaskContext context);
    int deleteByTaskId(Integer taskId);
    /** 某员工的执行快照行数（归档守卫/验收用）。快照是分配与配置历史审计证据
     * （Issue #40），员工归档（软删除）后仍保留，不提供按员工删除快照的入口 */
    int countByEmployeeId(Integer employeeId);
    /** 今日实际分配次数，转出不返还已经耗用的额度。 */
    int countTodayAssignments(Integer employeeId);
}
