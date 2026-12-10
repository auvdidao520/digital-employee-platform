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
    /** 启用中且指派给该员工的定时任务数（员工归档守卫用，Issue #51 CR 修订） */
    int countEnabledByAssignee(Integer employeeId);
    List<ScheduledTask> findDue(@Param("now") Date now);
    int insert(ScheduledTask schedule);
    int update(ScheduledTask schedule);
    int deleteById(Integer id);
    int updateRunTimes(@Param("id") Integer id, @Param("lastRunAt") Date lastRunAt, @Param("nextRunAt") Date nextRunAt);
    int insertRun(ScheduledTaskRun run);
    List<ScheduledTaskRun> findRuns(Integer scheduleId);
}
