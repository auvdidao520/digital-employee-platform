package com.auv.dep.service.impl;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.mapper.AgentConfigMapper;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.PerformanceRecordMapper;
import com.auv.dep.mapper.ScheduledTaskMapper;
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

    @Autowired
    private ScheduledTaskMapper scheduledTaskMapper;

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
        // 已归档员工档案冻结（Issue #51 CR 修订）：归档后不可再改档案，避免历史身份被回改
        DigitalEmployee existing = employee.getId() == null ? null : employeeMapper.findById(employee.getId());
        if (existing != null && existing.archivedFlag()) {
            throw new IllegalStateException("员工「" + existing.getName() + "」已归档，档案不可修改");
        }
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
     * 员工归档（软删除）与守卫（Issue #51，CR 修订后口径）：
     * 初版为硬删除 + 删快照，被 CR 否决——agent_task_context 是 #40 要求的分配/配置
     * 历史审计证据，删员工不能删审计。现改为软删除：员工行保留并置 archived 标记，
     * 快照、运行配置、绩效记录全部保留；归档员工退出在册列表（findAll 过滤）、
     * Router 候选与一切新指派/转交/测试运行（各入口显式拦截），历史视图凭保留行
     * 与绩效盖戳照常解析其身份并标注「已归档」。
     * 守卫（任一不通过抛 IllegalStateException，Controller 转成带原因的业务失败响应）：
     * 1. 有进行中任务（待接单/执行中/待审核）时拒绝归档，避免任务负责人指向不再接单的员工；
     * 2. 有启用中的定时任务指派给该员工时拒绝归档，避免后续触发指向已归档员工
     *    （停用状态的定时任务保留指派并标注归档，重新启用时由 ScheduleService 校验拦截）；
     * 3. 归档前把姓名/岗位盖戳进该员工的全部绩效记录（与初版一致的归档身份口径），
     *    排行榜据 archived 标记以归档身份保留其历史。
     * 方法名与 DELETE 接口保持 delete 不变，语义为归档。
     */
    @Override
    @Transactional
    public boolean delete(Integer id) {
        DigitalEmployee employee = employeeMapper.findById(id);
        if (employee == null || employee.archivedFlag()) {
            return false;
        }
        int active = employeeMapper.countActiveTasks(id);
        if (active > 0) {
            throw new IllegalStateException("该员工有 " + active
                    + " 个进行中任务（待接单/执行中/待审核），请先转交或完成后再归档");
        }
        int schedules = scheduledTaskMapper.countEnabledByAssignee(id);
        if (schedules > 0) {
            throw new IllegalStateException("该员工有 " + schedules
                    + " 个启用中的定时任务指派，请先改派或停用后再归档");
        }
        performanceRecordMapper.archiveEmployeeIdentity(id, employee.getName(), employee.getRoleType());
        return employeeMapper.archiveById(id) > 0;
    }

    /** 推导展示状态与任务计数：已归档→已归档；停用基线→已停用；有进行中任务→运行中；否则空闲 */
    private void enrich(DigitalEmployee e) {
        int active = employeeMapper.countActiveTasks(e.getId());
        e.setActiveTaskCount(active);
        e.setTodayTaskCount(agentTaskContextMapper.countTodayAssignments(e.getId(), null));
        if (e.archivedFlag()) {
            e.setAgentStatus("已归档");
        } else if ("停用".equals(e.getStatus())) {
            e.setAgentStatus("已停用");
        } else if (active > 0) {
            e.setAgentStatus("运行中");
        } else {
            e.setAgentStatus("空闲");
        }
    }
}
