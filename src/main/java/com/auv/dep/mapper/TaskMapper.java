package com.auv.dep.mapper;

import com.auv.dep.entity.Task;
import org.apache.ibatis.annotations.Param;

import java.util.List;
import java.util.Map;

public interface TaskMapper {
    List<Task> findList(@Param("status") String status, @Param("employeeId") Integer employeeId);
    Task findById(Integer id);
    int insert(Task task);
    int update(Task task);
    int countAll();
    int countByStatus(String status);
    List<Map<String, Object>> countGroupByStatus();
    List<Task> findRecent(int limit);
    /** 已下发 Vika 但未回收完成的任务（Issue #14 定时同步用） */
    List<Task> findVikaPending();
}
