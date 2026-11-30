package com.auv.dep.mapper;

import com.auv.dep.entity.AgentConfig;

public interface AgentConfigMapper {
    AgentConfig findByEmployeeId(Integer employeeId);
    int insert(AgentConfig config);
    int update(AgentConfig config);
    int deleteByEmployeeId(Integer employeeId);
}
