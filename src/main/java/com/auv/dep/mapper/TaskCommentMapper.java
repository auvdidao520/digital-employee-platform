package com.auv.dep.mapper;

import com.auv.dep.entity.TaskComment;

import java.util.List;

public interface TaskCommentMapper {
    List<TaskComment> findByTaskId(Integer taskId);
    int insert(TaskComment comment);
}
