package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/**
 * 智能体运行配置（Issue #24），对应 agent_config 表，与 digital_employee 一对一。
 * 数字员工即一个 OVSA 智能体实例，本配置决定它接任务时的执行上下文与资源上限。
 */
public class AgentConfig {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private Integer employeeId;
    /** 系统提示词：分配任务时作为执行上下文下发 */
    private String systemPrompt;
    /** 启用工具清单，逗号分隔，取值见 AgentDefaults.TOOL_CATALOG */
    private String tools;
    /** 长期记忆开关：开启时执行上下文带入历史绩效与近期任务摘要 */
    private Boolean memoryEnabled;
    /** 生成参数：温度（0–2） */
    private Double temperature;
    /** 生成参数：单次最大 token */
    private Integer maxTokens;
    /** 并发上限：同时进行中任务数上限 */
    private Integer concurrencyLimit;
    /** 每日任务上限：自然日内最多新接任务数 */
    private Integer dailyTaskLimit;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date updateTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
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
    public Date getUpdateTime() { return updateTime; }
    public void setUpdateTime(Date updateTime) { this.updateTime = updateTime; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
