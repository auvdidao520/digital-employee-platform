package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 数字员工（Worker，原型为 OVSA 实例），对应 digital_employee 表 */
public class DigitalEmployee {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private String name;
    /** 岗位：代码审查 / 代码实现 / Bug 修复 / 单元测试 / 技术文档（coding 预设，总纲 #32） */
    private String roleType;
    /** 技能清单，逗号分隔 */
    private String skills;
    /** 状态：空闲 / 忙碌 / 停用 */
    private String status;
    private String baseModel;
    /** 绑定的 Vika（OVSA）实例标识，下发任务时作为 ChatRequest.user_id 传入；为空 = 未绑定，走平台内模拟流转（Issue #14） */
    private String vikaInstance;
    private Integer totalTasks;
    private Double avgScore;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;
    /** 归档（软删除）标记（Issue #51 CR 修订）：1 = 已归档。归档员工行保留，
     * 退出在册列表/Router 候选/派单与指派，快照、配置、绩效历史不删 */
    private Integer archived;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date archivedTime;

    // 展示字段（服务层推导，非表列，Issue #24）：状态不靠手填——
    // 已停用（状态基线为停用）/ 运行中（有进行中任务）/ 空闲（启用且无进行中任务）
    private String agentStatus;
    private Integer activeTaskCount;
    private Integer todayTaskCount;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getRoleType() { return roleType; }
    public void setRoleType(String roleType) { this.roleType = roleType; }
    public String getSkills() { return skills; }
    public void setSkills(String skills) { this.skills = skills; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getBaseModel() { return baseModel; }
    public void setBaseModel(String baseModel) { this.baseModel = baseModel; }
    public String getVikaInstance() { return vikaInstance; }
    public void setVikaInstance(String vikaInstance) { this.vikaInstance = vikaInstance; }
    public Integer getTotalTasks() { return totalTasks; }
    public void setTotalTasks(Integer totalTasks) { this.totalTasks = totalTasks; }
    public Double getAvgScore() { return avgScore; }
    public void setAvgScore(Double avgScore) { this.avgScore = avgScore; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public Integer getArchived() { return archived; }
    public void setArchived(Integer archived) { this.archived = archived; }
    public Date getArchivedTime() { return archivedTime; }
    public void setArchivedTime(Date archivedTime) { this.archivedTime = archivedTime; }
    /** 是否已归档（软删除）。不用 is/get 前缀命名，避免与 archived 字段构成重复的 Jackson 属性 */
    public boolean archivedFlag() { return archived != null && archived == 1; }
    public String getAgentStatus() { return agentStatus; }
    public void setAgentStatus(String agentStatus) { this.agentStatus = agentStatus; }
    public Integer getActiveTaskCount() { return activeTaskCount; }
    public void setActiveTaskCount(Integer activeTaskCount) { this.activeTaskCount = activeTaskCount; }
    public Integer getTodayTaskCount() { return todayTaskCount; }
    public void setTodayTaskCount(Integer todayTaskCount) { this.todayTaskCount = todayTaskCount; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
