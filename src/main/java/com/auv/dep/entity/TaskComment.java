package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.Date;

/** 协作留言，对应 task_comment 表 */
public class TaskComment {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private Integer taskId;
    private String authorName;
    private String content;
    private String requestKey;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public Integer getTaskId() { return taskId; }
    public void setTaskId(Integer taskId) { this.taskId = taskId; }
    public String getAuthorName() { return authorName; }
    public void setAuthorName(String authorName) { this.authorName = authorName; }
    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }
    @JsonIgnore
    public String getRequestKey() { return requestKey; }
    public void setRequestKey(String requestKey) { this.requestKey = requestKey; }
    public Date getCreateTime() { return createTime; }
    /** 仅供会话混排按实际时刻排序（Issue #423）；展示仍用 createTime 的分钟精度。 */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    public Long getCreateTimeMillis() { return createTime == null ? null : createTime.getTime(); }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
