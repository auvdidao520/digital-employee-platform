package com.auv.dep.mapper;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;
import org.apache.ibatis.annotations.Param;

import java.util.Date;
import java.util.List;

public interface ScheduledTaskMapper {
    /** 某空间的定时任务定义（Issue #64） */
    List<ScheduledTask> findAll(@Param("spaceId") Integer spaceId);
    ScheduledTask findById(Integer id);
    /** 启用中且指派给该员工的定时任务数（员工归档守卫用，Issue #51 CR 修订）；
        带空间限定（Issue #64 复核清单 4），只数本空间的指派 */
    int countEnabledByAssignee(@Param("employeeId") Integer employeeId, @Param("spaceId") Integer spaceId);
    List<ScheduledTask> findDue(@Param("now") Date now);
    int insert(ScheduledTask schedule);
    int update(ScheduledTask schedule);
    int deleteById(Integer id);
    int updateRunTimes(@Param("id") Integer id, @Param("lastRunAt") Date lastRunAt, @Param("nextRunAt") Date nextRunAt);
    /** Advance only the still-enabled occurrence whose exact due time was read. */
    int claimDueRun(@Param("spaceId") Integer spaceId, @Param("id") Integer id, @Param("dueAt") Date dueAt,
                    @Param("firedAt") Date firedAt, @Param("nextRunAt") Date nextRunAt);
    int insertRun(ScheduledTaskRun run);
    int updateRunResult(ScheduledTaskRun run);
    /** Issue #430：凭原工单已持久化的负责人/状态对账补写迟到回执，返回补写行数 */
    int reconcileRunReceipts();
    List<ScheduledTaskRun> findRuns(Integer scheduleId);
}
