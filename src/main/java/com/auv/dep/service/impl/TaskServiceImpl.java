package com.auv.dep.service.impl;

import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.SubTaskMapper;
import com.auv.dep.mapper.TaskCommentMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.RouterService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaDispatchService;
import com.auv.dep.vo.DispatchResultVO;
import com.auv.dep.vo.TaskDetailVO;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Date;
import java.util.List;

@Service
public class TaskServiceImpl implements TaskService {

    @Autowired
    private TaskMapper taskMapper;

    @Autowired
    private SubTaskMapper subTaskMapper;

    @Autowired
    private TaskStepMapper taskStepMapper;

    @Autowired
    private TaskCommentMapper taskCommentMapper;

    @Autowired
    private RouterService routerService;

    @Autowired
    private PerformanceService performanceService;

    @Autowired
    private VikaDispatchService vikaDispatchService;

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private AgentService agentService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Override
    public List<Task> list(Integer spaceId, String status, Integer employeeId) {
        return taskMapper.findList(spaceId, status, employeeId);
    }

    @Override
    public TaskDetailVO detail(Integer spaceId, Integer id) {
        Task task = taskMapper.findById(id);
        if (task == null || !spaceId.equals(task.getSpaceId())) {
            return null; // 不存在与不属于本空间不区分，避免泄露他人数据存在性（Issue #64）
        }
        TaskDetailVO vo = new TaskDetailVO();
        vo.setTask(task);
        vo.setSubtasks(subTaskMapper.findByTaskId(id));
        vo.setSteps(taskStepMapper.findByTaskId(id));
        vo.setComments(taskCommentMapper.findByTaskId(id));
        vo.setPerformance(performanceService.recordOfTask(id));
        vo.setAgentContext(agentService.contextOfTask(id));
        return vo;
    }

    @Override
    @Transactional
    public Task create(Task task, Integer creatorId) {
        task.setCreatorId(creatorId);
        task.setSpaceId(creatorId); // 空间归属随创建人落定，忽略前端提交的任何空间字段（Issue #64）
        // 创建接口只创建待派发任务，负责人和成果由后续受控流程写入。
        task.setAssigneeId(null);
        task.setDeliverable(null);
        task.setVikaSessionId(null);
        task.setStatus("待派发");
        task.setRejectCount(0);
        task.setTransferCount(0);
        // 发布幂等（Issue #429）：提交编号归属取创建人，与留言 request_key 同口径；
        // 不带编号（定时/内部建单）保持每次新建。编号键只由服务端拼装，不信前端直传。
        task.setRequestKey(task.getRequestId() == null ? null
                : creatorId + ":" + task.getRequestId());
        int inserted = taskMapper.insert(task);
        if (inserted == 0) {
            // 回执丢失后的顺序重试：取回第一次已创建的工单，不重复落单/留痕
            Task previous = taskMapper.findByRequest(creatorId, task.getRequestKey());
            if (previous == null) throw new IllegalStateException("Missing replayed task");
            if (!sameSubmission(task, previous)) {
                throw new com.auv.dep.common.TaskInputException(
                        "发布编号已用于其他内容，请重新发布");
            }
            return previous;
        }
        addStep(creatorId, task.getId(), "任务创建，等待 Router 派单");
        return taskMapper.findById(task.getId());
    }

    @Override
    public DispatchResultVO dispatch(Integer spaceId, Integer taskId) {
        Task task = requireTaskInSpace(spaceId, taskId);
        if (task.getNativeStage() != null) {
            throw new com.auv.dep.common.TaskStateException("该工单由数字领导派工");
        }
        if (!"待派发".equals(task.getStatus())) {
            throw new com.auv.dep.common.TaskStateException("只有「待派发」任务可以派单，当前状态：" + task.getStatus());
        }
        // Router 派单自带事务，先提交；本方法不包事务，避免 Vika 下发的 HTTP 长调用占用数据库连接
        DispatchResultVO result = routerService.dispatch(task);
        // 得单员工绑定了 Vika 实例时经适配层真实下发（Issue #14）；未启用/未绑定自动跳过，
        // 下发失败由适配层留痕降级，不影响派单结果
        vikaDispatchService.tryDispatch(taskId);
        return result;
    }

    @Override
    public Task assign(Integer spaceId, Integer taskId, Integer employeeId) {
        Task task = requireTaskInSpace(spaceId, taskId);
        if (task.getNativeStage() != null) {
            throw new com.auv.dep.common.TaskStateException("该工单由数字领导派工");
        }
        if (!"待派发".equals(task.getStatus())) {
            throw new com.auv.dep.common.TaskStateException("只有「待派发」任务可以手动指派，当前状态：" + task.getStatus());
        }
        DigitalEmployee employee = employeeMapper.findById(employeeId);
        if (employee == null || !spaceId.equals(employee.getSpaceId())) {
            throw new com.auv.dep.common.TaskInputException("智能体不存在：" + employeeId);
        }
        if (employee.archivedFlag()) {
            throw new com.auv.dep.common.TaskStateException("智能体「" + employee.getName() + "」已归档，不能指派");
        }
        // 原子段（独立事务）：容量校验 → 生成配置快照 → 更新负责人/状态 → 落快照与留痕；
        // 本方法不包事务，提交后再走 Vika 下发，避免 HTTP 长调用占用连接（与 dispatch 同构）
        agentService.assignAtomically(task, employee);
        vikaDispatchService.tryDispatch(taskId);
        return taskMapper.findById(taskId);
    }

    @Override
    public Task changeStatus(Integer spaceId, Integer taskId, String action, Double businessScore,
                             String deliverable, Integer newAssigneeId) {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        Task updated = tx.execute(ignored -> applyStatus(spaceId, taskId, action,
                businessScore, deliverable, newAssigneeId));
        if ("打回".equals(action) || "转交".equals(action)) {
            vikaDispatchService.tryDispatchAttempt(updated);
            return taskMapper.findById(taskId);
        }
        return updated;
    }

    private Task applyStatus(Integer spaceId, Integer taskId, String action, Double businessScore,
                             String deliverable, Integer newAssigneeId) {
        Task task = requireTaskInSpace(spaceId, taskId);
        if (task.getNativeStage() != null
                && (!"审核通过".equals(action) || !"delivery-confirmed".equals(task.getNativeStage()))) {
            throw new com.auv.dep.common.TaskStateException("原生工单须先核对实际交付，其他执行操作暂不支持");
        }
        Task update = new Task();
        update.setId(taskId);
        switch (action) {
            case "接单":
                requireStatus(task, "待接单", action);
                update.setStatus("执行中");
                taskMapper.update(update);
                addStep(spaceId, taskId, assigneeLabel(task) + "接单");
                break;
            case "提交":
                requireStatus(task, "执行中", action);
                update.setStatus("待审核");
                update.setSubmitTime(new Date());
                if (deliverable != null && !deliverable.isEmpty()) {
                    update.setDeliverable(deliverable);
                }
                taskMapper.update(update);
                addStep(spaceId, taskId, assigneeLabel(task) + "提交审核");
                break;
            case "审核通过":
                requireStatus(task, "待审核", action);
                update.setStatus("已完成");
                update.setFinishTime(new Date());
                taskMapper.update(update);
                addStep(spaceId, taskId, "主管审核通过");
                // 验收即结算：绩效引擎在 Issue #6 落地五维评分与公式计算
                Task finished = taskMapper.findById(taskId);
                if (task.getNativeStage() == null) performanceService.settle(finished, businessScore);
                else addStep(spaceId, taskId, "原生工单已人工验收，绩效待岗位映射与真实评估");
                break;
            case "打回":
                requireStatus(task, "待审核", action);
                restartAttempt(task, null);
                addStep(spaceId, taskId, "主管打回重做");
                break;
            case "转交":
                if (!"待接单".equals(task.getStatus()) && !"执行中".equals(task.getStatus())) {
                    throw new com.auv.dep.common.TaskStateException("当前状态「" + task.getStatus() + "」不能执行「转交」");
                }
                if (newAssigneeId == null) {
                    throw new com.auv.dep.common.TaskInputException("转交必须指定新负责人 newAssigneeId");
                }
                if (newAssigneeId.equals(task.getAssigneeId())) {
                    throw new com.auv.dep.common.TaskInputException("新负责人与当前负责人相同，无需转交");
                }
                DigitalEmployee newAssignee = employeeMapper.findById(newAssigneeId);
                if (newAssignee == null || !spaceId.equals(newAssignee.getSpaceId())) {
                    throw new com.auv.dep.common.TaskInputException("智能体不存在：" + newAssigneeId);
                }
                if (newAssignee.archivedFlag()) {
                    throw new IllegalStateException("智能体「" + newAssignee.getName() + "」已归档，不能转交");
                }
                // 转交同样受新智能体容量约束，并按其配置换新快照（Issue #24，随本事务一起提交）
                AgentTaskContext transferCtx = agentService.prepareContext(task, newAssignee, "任务转交");
                restartAttempt(task, newAssigneeId);
                addStep(spaceId, taskId, "任务转交，新负责人：" + newAssignee.getName());
                agentService.saveContext(transferCtx);
                break;
            default:
                throw new com.auv.dep.common.TaskInputException("未知操作：" + action);
        }
        return taskMapper.findById(taskId);
    }

    private void restartAttempt(Task previous, Integer newAssigneeId) {
        if (taskMapper.startNextAttempt(previous, newAssigneeId) != 1) {
            throw new TaskStateException("工单执行状态已变化，请刷新后再操作");
        }
        if (previous.getDeliverable() != null && !previous.getDeliverable().isEmpty()) {
            addComment(previous.getSpaceId(), previous.getId(), "上一轮产出",
                    previous.getDeliverable(), null);
        }
    }

    @Override
    @Transactional
    public TaskComment addComment(Integer spaceId, Integer taskId, String authorName, String content, String requestKey) {
        Task task = requireTaskInSpace(spaceId, taskId);
        TaskComment comment = new TaskComment();
        comment.setSpaceId(task.getSpaceId());
        comment.setTaskId(taskId);
        comment.setAuthorName(authorName);
        comment.setContent(content);
        comment.setRequestKey(requestKey);
        int inserted = taskCommentMapper.insert(comment);
        if (inserted != 0) return comment;
        TaskComment previous = taskCommentMapper.findByRequest(task.getSpaceId(), taskId, requestKey);
        if (previous == null) throw new IllegalStateException("Missing replayed comment");
        if (!content.equals(previous.getContent())) {
            throw new com.auv.dep.common.TaskInputException("留言编号已用于其他内容，请重新发送");
        }
        return previous;
    }

    @Override
    @Transactional
    public TaskStep addStep(Integer spaceId, Integer taskId, String content) {
        Task task = requireTaskInSpace(spaceId, taskId);
        TaskStep step = new TaskStep();
        step.setSpaceId(task.getSpaceId());
        step.setTaskId(taskId);
        step.setContent(content);
        taskStepMapper.insert(step);
        return step;
    }

    /** 同一提交编号重放时核对表单字段：内容被改过说明编号被误用，拒绝而非冒充原单（Issue #429） */
    private boolean sameSubmission(Task submitted, Task previous) {
        return java.util.Objects.equals(submitted.getTitle(), previous.getTitle())
                && java.util.Objects.equals(emptyToNull(submitted.getContent()),
                        emptyToNull(previous.getContent()))
                && java.util.Objects.equals(submitted.getPriority(), previous.getPriority())
                && java.util.Objects.equals(emptyToNull(submitted.getRequiredSkill()),
                        emptyToNull(previous.getRequiredSkill()))
                && java.util.Objects.equals(submitted.getDeadline(), previous.getDeadline());
    }

    private String emptyToNull(String value) {
        return value == null || value.isEmpty() ? null : value;
    }

    /** 归属校验：任务不存在或不属于该空间统一按「任务不存在」拒绝（Issue #64） */
    private Task requireTaskInSpace(Integer spaceId, Integer taskId) {
        Task task = taskMapper.findById(taskId);
        if (task == null || !spaceId.equals(task.getSpaceId())) {
            throw new com.auv.dep.common.TaskInputException("任务不存在：" + taskId);
        }
        return task;
    }

    private void requireStatus(Task task, String expected, String action) {
        if (!expected.equals(task.getStatus())) {
            throw new com.auv.dep.common.TaskStateException(
                    "当前状态「" + task.getStatus() + "」不能执行「" + action + "」，需要状态「" + expected + "」");
        }
    }

    private String assigneeLabel(Task task) {
        return task.getAssigneeName() == null ? "Worker " : task.getAssigneeName() + " ";
    }
}
