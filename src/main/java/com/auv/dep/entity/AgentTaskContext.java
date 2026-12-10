package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/**
 * 智能体执行上下文快照（Issue #24），对应 agent_task_context 表。
 * 任务被分配（Router 自动派单 / 手动指派 / 转交）时按当时配置生成并落库：
 * 配置之后再改不回改历史任务的快照；下发 Vika 时执行上下文原文随任务一并发送。
 */
public class AgentTaskContext {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private Integer taskId;
    private Integer employeeId;
    private String systemPrompt;
    private String tools;
    private Boolean memoryEnabled;
    private Double temperature;
    private Integer maxTokens;
    private Integer concurrencyLimit;
    private Integer dailyTaskLimit;
    /** 派单方式：Router 自动派单 / 手动指派 / 任务转交 */
    private String dispatchMode;
    /** 记忆上下文：开启时为历史绩效与近期任务摘要；关闭时明确记录不带入 */
    private String historyContext;
    /** 渲染后的执行上下文原文（下发 Vika 时使用） */
    private String executionContext;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public Integer getTaskId() { return taskId; }
    public void setTaskId(Integer taskId) { this.taskId = taskId; }
    public Integer getEmployeeId() { return employeeId; }
    public void setEmployeeId(Integer employeeId) { this.employeeId = employeeId; }
    public String getSystemPrompt() { return systemPrompt; }
    public void setSystemPrompt(String systemPrompt) { this.systemPrompt = systemPrompt; }
    public String getTools() { return tools; }
    public void setTools(String tools) { this.tools = tools; }
    public Boolean getMemoryEnabled() { return memoryEnabled; }
    public void setMemoryEnabled(Boolean memoryEnabled) { this.memoryEnabled = memoryEnabled; }
    public Double getTemperature() { return temperature; }
    public void setTemperature(Double temperature) { this.temperature = temperature; }
    public Integer getMaxTokens() { return maxTokens; }
    public void setMaxTokens(Integer maxTokens) { this.maxTokens = maxTokens; }
    public Integer getConcurrencyLimit() { return concurrencyLimit; }
    public void setConcurrencyLimit(Integer concurrencyLimit) { this.concurrencyLimit = concurrencyLimit; }
    public Integer getDailyTaskLimit() { return dailyTaskLimit; }
    public void setDailyTaskLimit(Integer dailyTaskLimit) { this.dailyTaskLimit = dailyTaskLimit; }
    public String getDispatchMode() { return dispatchMode; }
    public void setDispatchMode(String dispatchMode) { this.dispatchMode = dispatchMode; }
    public String getHistoryContext() { return historyContext; }
    public void setHistoryContext(String historyContext) { this.historyContext = historyContext; }
    public String getExecutionContext() { return executionContext; }
    public void setExecutionContext(String executionContext) { this.executionContext = executionContext; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
