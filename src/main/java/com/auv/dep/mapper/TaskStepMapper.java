package com.auv.dep.mapper;

import com.auv.dep.entity.TaskStep;

import java.util.List;

public interface TaskStepMapper {
    List<TaskStep> findByTaskId(Integer taskId);
    int insert(TaskStep step);
    int countByTaskId(Integer taskId);
}
