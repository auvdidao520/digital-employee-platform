package com.auv.dep.service.impl;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.mapper.AgentConfigMapper;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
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

    @Autowired
    private PerformanceRecordMapper performanceRecordMapper;

    @Override
    public List<DigitalEmployee> list() {
        List<DigitalEmployee> list = employeeMapper.findAll();
        for (DigitalEmployee e : list) {
            enrich(e);
        }
        return list;
    }

    @Override
    public DigitalEmployee get(Integer id) {
        DigitalEmployee e = employeeMapper.findById(id);
        if (e != null) {
            enrich(e);
        }
        return e;
    }

    @Override
    @Transactional
    public DigitalEmployee create(DigitalEmployee employee) {
        // 派生统计不接受外部写入（Issue #50）：新建员工一律从 0 起算，只由结算 refreshStats 刷新
        employee.setTotalTasks(0);
        employee.setAvgScore(0.0);
        if (employee.getStatus() == null || "停用".equals(employee.getStatus())) {
            employee.setStatus("空闲");
        }
        employeeMapper.insert(employee);
        // 新员工即新智能体：按岗位生成默认运行配置（Issue #24）
        agentConfigMapper.insert(AgentDefaults.defaultFor(employee));
        return employee;
    }

    @Override
    @Transactional
    public boolean update(DigitalEmployee employee) {
        // 派生统计不接受外部写入（Issue #50）：服务层显式清掉，Mapper 的 update 也已收口不含这两列
        employee.setTotalTasks(null);
        employee.setAvgScore(null);
        // 只带统计字段的请求在收口后没有任何可写档案字段：直接按「员工存在」返回，
        // 避免动态 SQL 拼出空 SET 子句（统计伪造仍不落库，验收口径不变）
        if (employee.getName() == null && employee.getRoleType() == null && employee.getSkills() == null
                && employee.getStatus() == null && employee.getBaseModel() == null
                && employee.getVikaInstance() == null) {
            return employeeMapper.findById(employee.getId()) != null;
        }
        // 状态收敛为启停基线：只有「停用」有意义，其余值一律归一为启用基线，
        // 展示状态（运行中/空闲/已停用）由 enrich 按任务实时推导，不靠手填（Issue #24）
        if (employee.getStatus() != null && !"停用".equals(employee.getStatus())) {
            employee.setStatus("空闲");
        }
        return employeeMapper.update(employee) > 0;
    }

    /**
     * 删除守卫与历史归档（Issue #51）：
     * 1. 有进行中任务（待接单/执行中/待审核）时拒绝删除并说明原因，避免任务负责人悬空；
     * 2. 删除前把姓名/岗位盖戳进该员工的全部绩效记录（归档），排行榜改记录驱动后
     *    历史仍以归档身份可查，不随员工行消失；
     * 3. 执行快照（agent_task_context）与运行配置随员工一并清理，不留孤儿行；
     *    任务本身的步骤/留言/产出留痕不受影响。
     * 守卫不通过时抛 IllegalStateException，Controller 转成带原因的业务失败响应。
     */
    @Override
    @Transactional
    public boolean delete(Integer id) {
        DigitalEmployee employee = employeeMapper.findById(id);
        if (employee == null) {
            return false;
        }
        int active = employeeMapper.countActiveTasks(id);
        if (active > 0) {
            throw new IllegalStateException("该员工有 " + active
                    + " 个进行中任务（待接单/执行中/待审核），请先转交或完成后再删除");
        }
        performanceRecordMapper.archiveEmployeeIdentity(id, employee.getName(), employee.getRoleType());
        agentTaskContextMapper.deleteByEmployeeId(id);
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
