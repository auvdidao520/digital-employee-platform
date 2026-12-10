package com.auv.dep.service;

import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.vo.DispatchResultVO;
import com.auv.dep.vo.TaskDetailVO;

import java.util.List;

/**
 * 任务服务。空间隔离（Issue #64）：除 create 外的方法都带 spaceId（当前登录空间主人
 * 的账号 id，由 Controller 从服务端会话取，不信任前端提交），Service 在入口按归属
 * 过滤/校验——任务不存在或不属于该空间一律按「任务不存在」处理，不泄露他人数据存在性。
 */
public interface TaskService {
    List<Task> list(Integer spaceId, String status, Integer employeeId);
    TaskDetailVO detail(Integer spaceId, Integer id);
    /** 创建任务：creatorId 即空间主人 id，任务空间归属随创建人落定 */
    Task create(Task task, Integer creatorId);
    /** 对「待派发」任务执行 Router 自动派单 */
    DispatchResultVO dispatch(Integer spaceId, Integer taskId);
    /**
     * 手动指派（Issue #24）：把「待派发」任务直接指派给指定智能体，
     * 与 Router 自动派单并存；同样受该智能体并发/每日上限约束并生成配置快照，
     * 已绑定 Vika 时随后经适配层下发。目标智能体必须同属该空间。
     */
    Task assign(Integer spaceId, Integer taskId, Integer employeeId);
    /**
     * 状态流转。action 取值：接单 / 提交 / 审核通过 / 打回 / 转交。
     * businessScore 仅「审核通过」时使用（主管对业务结果的评分，绩效结算依据）；
     * deliverable 仅「提交」时使用；newAssigneeId 仅「转交」时使用（必须同属该空间）。
     */
    Task changeStatus(Integer spaceId, Integer taskId, String action, Double businessScore,
                      String deliverable, Integer newAssigneeId);
    TaskComment addComment(Integer spaceId, Integer taskId, String authorName, String content, String requestKey);
    TaskStep addStep(Integer spaceId, Integer taskId, String content);
}
