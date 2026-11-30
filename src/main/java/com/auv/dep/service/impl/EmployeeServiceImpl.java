package com.auv.dep.service.impl;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.mapper.AgentConfigMapper;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.service.AgentDefaults;
import com.auv.dep.service.EmployeeService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
public class EmployeeServiceImpl implements EmployeeService {

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private AgentConfigMapper agentConfigMapper;

    @Autowired
    private AgentTaskContextMapper agentTaskContextMapper;

    @Override
    public List<DigitalEmployee> list(Integer spaceId) {
        List<DigitalEmployee> list = employeeMapper.findAllInSpace(spaceId);
        for (DigitalEmployee e : list) {
            enrich(e);
        }
        return list;
    }

    @Override
    public DigitalEmployee get(Integer spaceId, Integer id) {
        DigitalEmployee e = employeeMapper.findById(id);
        if (e == null || !spaceId.equals(e.getSpaceId())) {
            return null; // 不存在与不属于本空间不区分（Issue #64）
        }
        enrich(e);
        return e;
    }

    @Override
    @Transactional
    public DigitalEmployee create(Integer spaceId, DigitalEmployee employee) {
        employee.setSpaceId(spaceId); // 归属由服务端会话决定，忽略前端提交的空间字段（Issue #64）
        if (employee.getStatus() == null || "停用".equals(employee.getStatus())) {
            employee.setStatus("空闲");
        }
        employeeMapper.insert(employee);
        // 新员工即新智能体：按岗位生成默认运行配置（Issue #24），配置同属该空间
        AgentConfig config = AgentDefaults.defaultFor(employee);
        config.setSpaceId(spaceId);
        agentConfigMapper.insert(config);
        return employee;
    }

    @Override
    @Transactional
    public boolean update(Integer spaceId, DigitalEmployee employee) {
        DigitalEmployee existing = employeeMapper.findById(employee.getId());
        if (existing == null || !spaceId.equals(existing.getSpaceId())) {
            return false;
        }
        employee.setSpaceId(spaceId);
        // 状态收敛为启停基线：只有「停用」有意义，其余值一律归一为启用基线，
        // 展示状态（运行中/空闲/已停用）由 enrich 按任务实时推导，不靠手填（Issue #24）
        if (employee.getStatus() != null && !"停用".equals(employee.getStatus())) {
            employee.setStatus("空闲");
        }
        return employeeMapper.update(employee) > 0;
    }

    @Override
    @Transactional
    public boolean delete(Integer spaceId, Integer id) {
        DigitalEmployee existing = employeeMapper.findById(id);
        if (existing == null || !spaceId.equals(existing.getSpaceId())) {
            return false;
        }
        agentConfigMapper.deleteByEmployeeId(id);
        return employeeMapper.deleteById(id) > 0;
    }

    /** 推导展示状态与任务计数：停用基线→已停用；有进行中任务→运行中；否则空闲 */
    private void enrich(DigitalEmployee e) {
        int active = employeeMapper.countActiveTasks(e.getId());
        e.setActiveTaskCount(active);
        e.setTodayTaskCount(agentTaskContextMapper.countTodayAssignments(e.getId(), null));
        if ("停用".equals(e.getStatus())) {
            e.setAgentStatus("已停用");
        } else if (active > 0) {
            e.setAgentStatus("运行中");
        } else {
            e.setAgentStatus("空闲");
        }
    }
}
