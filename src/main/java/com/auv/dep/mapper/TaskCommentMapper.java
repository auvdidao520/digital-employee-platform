package com.auv.dep.mapper;

import com.auv.dep.entity.TaskComment;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface TaskCommentMapper {
    List<TaskComment> findByTaskId(Integer taskId);
    int insert(TaskComment comment);
    TaskComment findByRequest(@Param("spaceId") Integer spaceId, @Param("taskId") Integer taskId, @Param("requestKey") String requestKey);
}
