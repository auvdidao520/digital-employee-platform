package com.auv.dep.mapper;

import com.auv.dep.entity.Task;
import org.apache.ibatis.annotations.Param;

import java.util.Date;
import java.util.List;
import java.util.Map;

public interface TaskMapper {
    /** 任务列表：必须带空间范围（Issue #64），只返回该空间的任务 */
    List<Task> findList(@Param("spaceId") Integer spaceId,
                        @Param("status") String status,
                        @Param("employeeId") Integer employeeId);
    Task findById(Integer id);
    /** 按发布提交编号键取回已创建工单（Issue #429 回执丢失重试重放），限本空间 */
    Task findByRequest(@Param("spaceId") Integer spaceId, @Param("requestKey") String requestKey);
    int insert(Task task);
    int update(Task task);
    int startNextAttempt(@Param("expected") Task expected, @Param("newAssigneeId") Integer newAssigneeId);
    int bindVikaAttempt(@Param("expected") Task expected, @Param("sessionId") String sessionId);
    /** Vika 明确拒绝执行请求（未入队，Issue #395）：退回待派发并释放负责人/会话绑定 */
    int releaseVikaAttempt(@Param("expected") Task expected, @Param("sessionId") String sessionId,
                           @Param("expectedStatus") String expectedStatus);
    int finishVikaResult(@Param("expected") Task expected, @Param("deliverable") String deliverable);
    /** Claim a pending legacy task once, including if automatic and manual assignment race. */
    int claimPendingAssignment(@Param("spaceId") Integer spaceId, @Param("taskId") Integer taskId,
                               @Param("assigneeId") Integer assigneeId);
    /** 平台总量（运营总览用，跨空间聚合，Issue #30） */
    int countAll();
    /** 某空间的任务总数（看板与运营空间聚合用，Issue #64） */
    int countInSpace(@Param("spaceId") Integer spaceId);
    int countByStatusInSpace(@Param("spaceId") Integer spaceId, @Param("status") String status);
    List<Map<String, Object>> countGroupByStatusInSpace(@Param("spaceId") Integer spaceId);
    List<Task> findRecentInSpace(@Param("spaceId") Integer spaceId, @Param("limit") int limit);
    /** 某智能体的全部任务（按下单倒序），控制台任务区用（Issue #24） */
    List<Task> findByEmployeeId(Integer employeeId);
    /** 某智能体近期已完成任务（长期记忆上下文摘要用，Issue #24） */
    List<Task> findRecentCompletedByEmployeeId(@Param("employeeId") Integer employeeId,
                                               @Param("limit") int limit);
    /** 已下发 Vika 但未回收完成的任务（Issue #14 定时同步用） */
    List<Task> findVikaPending();
    /** 近 N 天按日任务量（运营总览趋势用，Issue #30；行含 day、cnt；分桶与窗口统一北京时间，Issue #342） */
    List<Map<String, Object>> countGroupByDay(@Param("days") int days);
    /** 某空间任务最晚创建时间（运营空间「最近活跃」用，Issue #64 按真实归属计算；
     *  返回 Date 走 UtcDateTypeHandler 按 UTC 解析，勿退回原始文本与本地格式化串比较，Issue #341） */
    Date maxCreateTimeInSpace(@Param("spaceId") Integer spaceId);
}
