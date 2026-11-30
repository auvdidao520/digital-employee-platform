package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 数字员工（Worker，原型为 OVSA 实例），对应 digital_employee 表 */
public class DigitalEmployee {
    private Integer id;
    private String name;
    /** 岗位：客服 / 运营 / 销售 / 财务 / 研发 / 行政 */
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
}
