package com.auv.dep.service;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;

import java.util.List;

/** 定时任务（总纲 #32 PR-B）：定义管理 + 到期触发生成任务走既有派单链路 */
public interface ScheduleService {
    List<ScheduledTask> list();
    ScheduledTask get(Integer id);
    ScheduledTask create(ScheduledTask schedule);
    ScheduledTask update(ScheduledTask schedule);
    boolean delete(Integer id);
    /** 启用/停用切换；启用时从当前时间重算下次执行 */
    ScheduledTask toggle(Integer id, boolean enabled);
    List<ScheduledTaskRun> runs(Integer scheduleId);
    /** 检查并触发全部到期任务，返回触发条数（调度器每分钟调用，也可手动调用） */
    int runDue();
}
