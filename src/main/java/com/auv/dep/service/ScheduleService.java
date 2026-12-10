package com.auv.dep.service;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;

import java.util.List;

/** 定时任务（总纲 #32 PR-B）：定义管理 + 到期触发生成任务走既有派单链路 */
public interface ScheduleService {
    /** 空间隔离（Issue #64）：管理类方法带 spaceId，跨空间按不存在处理 */
    List<ScheduledTask> list(Integer spaceId);
    ScheduledTask get(Integer spaceId, Integer id);
    ScheduledTask create(Integer spaceId, ScheduledTask schedule);
    ScheduledTask update(Integer spaceId, ScheduledTask schedule);
    boolean delete(Integer spaceId, Integer id);
    /** 启用/停用切换；启用时从当前时间重算下次执行 */
    ScheduledTask toggle(Integer spaceId, Integer id, boolean enabled);
    List<ScheduledTaskRun> runs(Integer spaceId, Integer scheduleId);
    /** 检查并触发全部到期任务（系统级调度，逐条按各自空间生成任务），返回触发条数 */
    int runDue();
}
