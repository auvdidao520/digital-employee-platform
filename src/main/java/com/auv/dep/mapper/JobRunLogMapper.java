package com.auv.dep.mapper;

import com.auv.dep.entity.JobRunLog;

import java.util.List;

public interface JobRunLogMapper {
    int insert(JobRunLog log);

    /** 最近 N 条定时任务执行记录（运行监控页） */
    List<JobRunLog> findRecent(int limit);
}
