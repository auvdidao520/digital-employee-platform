package com.auv.dep.vo;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;

import java.util.List;

/**
 * 智能体控制台数据（Issue #24）：档案（实体内含推导状态与任务计数）
 * + 运行配置 + 它的任务 + 绩效摘要。列表页只用 employee/config 两部分。
 */
public class AgentConsoleVO {
    private DigitalEmployee employee;
    private AgentConfig config;
    /** 该智能体的全部任务（按下单倒序），控制台内再分进行中/近期 */
    private List<Task> tasks;
    /** 绩效摘要：复用绩效页同源数据（最新五维 + 趋势） */
    private EmployeePerfVO performance;

    public DigitalEmployee getEmployee() { return employee; }
    public void setEmployee(DigitalEmployee employee) { this.employee = employee; }
    public AgentConfig getConfig() { return config; }
    public void setConfig(AgentConfig config) { this.config = config; }
    public List<Task> getTasks() { return tasks; }
    public void setTasks(List<Task> tasks) { this.tasks = tasks; }
    public EmployeePerfVO getPerformance() { return performance; }
    public void setPerformance(EmployeePerfVO performance) { this.performance = performance; }
}
