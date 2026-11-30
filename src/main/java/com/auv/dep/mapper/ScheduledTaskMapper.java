package com.auv.dep.mapper;

import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;
import org.apache.ibatis.annotations.Param;

import java.util.Date;
import java.util.List;

public interface ScheduledTaskMapper {
    List<ScheduledTask> findAll();
    ScheduledTask findById(Integer id);
    List<ScheduledTask> findDue(@Param("now") Date now);
    int insert(ScheduledTask schedule);
    int update(ScheduledTask schedule);
    int deleteById(Integer id);
    int updateRunTimes(@Param("id") Integer id, @Param("lastRunAt") Date lastRunAt, @Param("nextRunAt") Date nextRunAt);
    int insertRun(ScheduledTaskRun run);
    List<ScheduledTaskRun> findRuns(Integer scheduleId);
}
