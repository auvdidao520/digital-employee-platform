package com.auv.dep.mapper;

import com.auv.dep.entity.AgentConfig;

public interface AgentConfigMapper {
    AgentConfig findByEmployeeId(Integer employeeId);
    int insert(AgentConfig config);
    int update(AgentConfig config);
    // 员工归档（软删除）后运行配置作为历史保留，不提供按员工删除配置的入口（Issue #51 CR 修订）
}
