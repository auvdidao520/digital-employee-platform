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
}
