package com.auv.dep.service.impl;

import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.SubTaskMapper;
import com.auv.dep.mapper.TaskCommentMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.service.RouterService;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaDispatchService;
import com.auv.dep.vo.DispatchResultVO;
import com.auv.dep.vo.TaskDetailVO;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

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

    @Override
    public List<Task> list(String status, Integer employeeId) {
        return taskMapper.findList(status, employeeId);
    }

    @Override
    public TaskDetailVO detail(Integer id) {
        Task task = taskMapper.findById(id);
        if (task == null) {
            return null;
        }
        TaskDetailVO vo = new TaskDetailVO();
        vo.setTask(task);
        vo.setSubtasks(subTaskMapper.findByTaskId(id));
        vo.setSteps(taskStepMapper.findByTaskId(id));
        vo.setComments(taskCommentMapper.findByTaskId(id));
        vo.setPerformance(performanceService.recordOfTask(id));
        return vo;
    }

    @Override
    @Transactional
    public Task create(Task task, Integer creatorId) {
        task.setCreatorId(creatorId);
        task.setStatus("待派发");
        task.setRejectCount(0);
        task.setTransferCount(0);
        taskMapper.insert(task);
        addStep(task.getId(), "任务创建，等待 Router 派单");
        return taskMapper.findById(task.getId());
    }

    @Override
    public DispatchResultVO dispatch(Integer taskId) {
        Task task = requireTask(taskId);
        if (!"待派发".equals(task.getStatus())) {
            throw new IllegalStateException("只有「待派发」任务可以派单，当前状态：" + task.getStatus());
        }
        // Router 派单自带事务，先提交；本方法不包事务，避免 Vika 下发的 HTTP 长调用占用数据库连接
        DispatchResultVO result = routerService.dispatch(task);
        // 得单员工绑定了 Vika 实例时经适配层真实下发（Issue #14）；未启用/未绑定自动跳过，
        // 下发失败由适配层留痕降级，不影响派单结果
        vikaDispatchService.tryDispatch(taskId);
        return result;
    }

    @Override
    @Transactional
    public Task changeStatus(Integer taskId, String action, Double businessScore,
                             String deliverable, Integer newAssigneeId) {
        Task task = requireTask(taskId);
        Task update = new Task();
        update.setId(taskId);
        switch (action) {
            case "接单":
                requireStatus(task, "待接单", action);
                update.setStatus("执行中");
                taskMapper.update(update);
                addStep(taskId, assigneeLabel(task) + "接单");
                break;
            case "提交":
                requireStatus(task, "执行中", action);
                update.setStatus("待审核");
                if (deliverable != null && !deliverable.isEmpty()) {
                    update.setDeliverable(deliverable);
                }
                taskMapper.update(update);
                addStep(taskId, assigneeLabel(task) + "提交审核");
                break;
            case "审核通过":
                requireStatus(task, "待审核", action);
                update.setStatus("已完成");
                update.setFinishTime(new Date());
                taskMapper.update(update);
                addStep(taskId, "主管审核通过");
                // 验收即结算：绩效引擎在 Issue #6 落地五维评分与公式计算
                Task finished = taskMapper.findById(taskId);
                performanceService.settle(finished, businessScore);
                break;
            case "打回":
                requireStatus(task, "待审核", action);
                update.setStatus("执行中");
                update.setRejectCount((task.getRejectCount() == null ? 0 : task.getRejectCount()) + 1);
                taskMapper.update(update);
                addStep(taskId, "主管打回重做");
                break;
            case "转交":
                if (!"待接单".equals(task.getStatus()) && !"执行中".equals(task.getStatus())) {
                    throw new IllegalStateException("当前状态「" + task.getStatus() + "」不能执行「转交」");
                }
                if (newAssigneeId == null) {
                    throw new IllegalArgumentException("转交必须指定新负责人 newAssigneeId");
                }
                update.setStatus("待接单");
                update.setAssigneeId(newAssigneeId);
                update.setTransferCount((task.getTransferCount() == null ? 0 : task.getTransferCount()) + 1);
                taskMapper.update(update);
                addStep(taskId, "任务转交，新负责人 ID=" + newAssigneeId);
                break;
            default:
                throw new IllegalArgumentException("未知操作：" + action);
        }
        return taskMapper.findById(taskId);
    }

    @Override
    @Transactional
    public TaskComment addComment(Integer taskId, String authorName, String content) {
        requireTask(taskId);
        TaskComment comment = new TaskComment();
        comment.setTaskId(taskId);
        comment.setAuthorName(authorName);
        comment.setContent(content);
        taskCommentMapper.insert(comment);
        return comment;
    }

    @Override
    @Transactional
    public TaskStep addStep(Integer taskId, String content) {
        TaskStep step = new TaskStep();
        step.setTaskId(taskId);
        step.setContent(content);
        taskStepMapper.insert(step);
        return step;
    }

    private Task requireTask(Integer taskId) {
        Task task = taskMapper.findById(taskId);
        if (task == null) {
            throw new IllegalArgumentException("任务不存在：" + taskId);
        }
        return task;
    }

    private void requireStatus(Task task, String expected, String action) {
        if (!expected.equals(task.getStatus())) {
            throw new IllegalStateException(
                    "当前状态「" + task.getStatus() + "」不能执行「" + action + "」，需要状态「" + expected + "」");
        }
    }

    private String assigneeLabel(Task task) {
        return task.getAssigneeName() == null ? "Worker " : task.getAssigneeName() + " ";
    }
}
