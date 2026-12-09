package com.auv.dep.service;

import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.vo.DispatchResultVO;
import com.auv.dep.vo.TaskDetailVO;

import java.util.List;

public interface TaskService {
    List<Task> list(String status, Integer employeeId);
    TaskDetailVO detail(Integer id);
    Task create(Task task, Integer creatorId);
    /** 对「待派发」任务执行 Router 自动派单 */
    DispatchResultVO dispatch(Integer taskId);
    /**
     * 手动指派（Issue #24）：把「待派发」任务直接指派给指定智能体，
     * 与 Router 自动派单并存；同样受该智能体并发/每日上限约束并生成配置快照，
     * 已绑定 Vika 时随后经适配层下发。
     */
    Task assign(Integer taskId, Integer employeeId);
    /**
     * 状态流转。action 取值：接单 / 提交 / 审核通过 / 打回 / 转交。
     * businessScore 仅「审核通过」时使用（主管对业务结果的评分，绩效结算依据）；
     * deliverable 仅「提交」时使用；newAssigneeId 仅「转交」时使用。
     */
    Task changeStatus(Integer taskId, String action, Double businessScore,
                      String deliverable, Integer newAssigneeId);
    TaskComment addComment(Integer taskId, String authorName, String content, String requestKey);
    TaskStep addStep(Integer taskId, String content);
}
