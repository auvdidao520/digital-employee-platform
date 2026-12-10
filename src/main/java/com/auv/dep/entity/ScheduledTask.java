package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 定时任务定义（总纲 #32 PR-B），对应 scheduled_task 表 */
public class ScheduledTask {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private String name;
    /** 周期表达式（Spring 6 字段 cron：秒 分 时 日 月 周） */
    private String cronExpr;
    /** 预设频率：HOURLY / DAILY / WEEKLY / CUSTOM（CUSTOM 时 cronExpr 为用户填写值） */
    private String preset;
    private String taskTitle;
    private String taskContent;
    private String requiredSkill;
    /** 指派员工；为空 = 由 Router 派单 */
    private Integer assigneeId;
    private Integer enabled;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date lastRunAt;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date nextRunAt;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;
    // 展示字段
    private String assigneeName;
    /** 指派员工是否已归档（展示字段，JOIN 派生，Issue #51 CR 修订） */
    private Integer assigneeArchived;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getCronExpr() { return cronExpr; }
    public void setCronExpr(String cronExpr) { this.cronExpr = cronExpr; }
    public String getPreset() { return preset; }
    public void setPreset(String preset) { this.preset = preset; }
    public String getTaskTitle() { return taskTitle; }
    public void setTaskTitle(String taskTitle) { this.taskTitle = taskTitle; }
    public String getTaskContent() { return taskContent; }
    public void setTaskContent(String taskContent) { this.taskContent = taskContent; }
    public String getRequiredSkill() { return requiredSkill; }
    public void setRequiredSkill(String requiredSkill) { this.requiredSkill = requiredSkill; }
    public Integer getAssigneeId() { return assigneeId; }
    public void setAssigneeId(Integer assigneeId) { this.assigneeId = assigneeId; }
    public Integer getEnabled() { return enabled; }
    public void setEnabled(Integer enabled) { this.enabled = enabled; }
    public Date getLastRunAt() { return lastRunAt; }
    public void setLastRunAt(Date lastRunAt) { this.lastRunAt = lastRunAt; }
    public Date getNextRunAt() { return nextRunAt; }
    public void setNextRunAt(Date nextRunAt) { this.nextRunAt = nextRunAt; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public String getAssigneeName() { return assigneeName; }
    public void setAssigneeName(String assigneeName) { this.assigneeName = assigneeName; }
    public Integer getAssigneeArchived() { return assigneeArchived; }
    public void setAssigneeArchived(Integer assigneeArchived) { this.assigneeArchived = assigneeArchived; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
