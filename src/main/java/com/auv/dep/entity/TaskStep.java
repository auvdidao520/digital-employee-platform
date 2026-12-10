package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.Date;

/** 执行步骤（Worker 留痕），对应 task_step 表 */
public class TaskStep {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private Integer taskId;
    private String content;
    /** 来源：平台 / Vika 同步（Issue #14，详情页据此标注） */
    private String source;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date stepTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public Integer getTaskId() { return taskId; }
    public void setTaskId(Integer taskId) { this.taskId = taskId; }
    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }
    public String getSource() { return source; }
    public void setSource(String source) { this.source = source; }
    public Date getStepTime() { return stepTime; }
    /** 仅供会话混排按实际时刻排序（Issue #423）；展示仍用 stepTime 的分钟精度。 */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    public Long getStepTimeMillis() { return stepTime == null ? null : stepTime.getTime(); }
    public void setStepTime(Date stepTime) { this.stepTime = stepTime; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
