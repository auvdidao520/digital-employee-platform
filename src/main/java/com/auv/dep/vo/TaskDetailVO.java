package com.auv.dep.vo;

import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.entity.SubTask;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;

import java.util.List;

/** 任务详情下钻页数据：任务本体 + 子任务 + 执行步骤 + 留言 + 本单绩效 */
public class TaskDetailVO {
    private Task task;
    private List<SubTask> subtasks;
    private List<TaskStep> steps;
    private List<TaskComment> comments;
    private PerformanceRecord performance;
    /** 智能体执行上下文快照（Issue #24），未分配或老任务无快照时为 null */
    private AgentTaskContext agentContext;

    public Task getTask() { return task; }
    public void setTask(Task task) { this.task = task; }
    public List<SubTask> getSubtasks() { return subtasks; }
    public void setSubtasks(List<SubTask> subtasks) { this.subtasks = subtasks; }
    public List<TaskStep> getSteps() { return steps; }
    public void setSteps(List<TaskStep> steps) { this.steps = steps; }
    public List<TaskComment> getComments() { return comments; }
    public void setComments(List<TaskComment> comments) { this.comments = comments; }
    public PerformanceRecord getPerformance() { return performance; }
    public void setPerformance(PerformanceRecord performance) { this.performance = performance; }
    public AgentTaskContext getAgentContext() { return agentContext; }
    public void setAgentContext(AgentTaskContext agentContext) { this.agentContext = agentContext; }
}
