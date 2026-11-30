package com.auv.dep.mapper;

import com.auv.dep.entity.SubTask;

import java.util.List;

public interface SubTaskMapper {
    List<SubTask> findByTaskId(Integer taskId);
    int insert(SubTask subTask);
}
