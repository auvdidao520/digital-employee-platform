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
    /** 某智能体的全部任务（按下单倒序），控制台任务区用（Issue #24） */
    List<Task> findByEmployeeId(Integer employeeId);
    /** 某智能体近期已完成任务（长期记忆上下文摘要用，Issue #24） */
    List<Task> findRecentCompletedByEmployeeId(@Param("employeeId") Integer employeeId,
                                               @Param("limit") int limit);
    /** 已下发 Vika 但未回收完成的任务（Issue #14 定时同步用） */
    List<Task> findVikaPending();
    /** 近 N 天按日任务量（运营总览趋势用，Issue #30；行含 day、cnt） */
    List<Map<String, Object>> countGroupByDay(@Param("days") int days);
    /** 全部任务里最晚的创建时间（运营口径的「最近活跃」近似，Issue #30） */
    String maxCreateTime();
}
