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

    /** 短字段纵深校验（Issue #46）：员工名等展示字段拒绝尖括号，防止脏数据进库（前端已全站转义） */
    private void checkDisplayFields(DigitalEmployee employee) {
        String name = employee.getName();
        if (name == null || name.trim().isEmpty() || name.length() > 50
                || name.chars().anyMatch(ch -> "<>".indexOf(ch) >= 0)) {
            throw new IllegalArgumentException("员工名不合法（必填、长度 ≤50 且不含尖括号）");
        }
    }

    @Override
    @Transactional
    public DigitalEmployee create(Integer spaceId, DigitalEmployee employee) {
        employee.setSpaceId(spaceId); // 归属由服务端会话决定，忽略前端提交的空间字段（Issue #64）
        checkDisplayFields(employee);
        // 派生统计不接受外部写入（Issue #50）：新建员工一律从 0 起算，只由结算 refreshStats 刷新
        employee.setTotalTasks(0);
        employee.setAvgScore(0.0);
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
        // 部分更新（如只传 id/status 的启停）不带姓名：仅在 name 非 null 时才做展示字段校验（CR #75-1）；
        // create 仍强制要求姓名，口径不变
        if (employee.getName() != null) {
            checkDisplayFields(employee);
        }
        // 派生统计不接受外部写入（Issue #50）：服务层显式清掉，Mapper 的 update 也已收口不含这两列
        employee.setTotalTasks(null);
        employee.setAvgScore(null);
        // 只带统计字段的请求在收口后没有任何可写档案字段：员工已在上方确认存在且属本空间，
        // 直接返回 true，避免动态 SQL 拼出空 SET 子句（统计伪造仍不落库，验收口径不变）
        if (employee.getName() == null && employee.getRoleType() == null && employee.getSkills() == null
                && employee.getStatus() == null && employee.getBaseModel() == null
                && employee.getVikaInstance() == null) {
            return true;
        }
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
