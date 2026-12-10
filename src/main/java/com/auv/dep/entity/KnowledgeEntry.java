package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/**
 * 知识库条目（总纲 #32 PR-C），对应 knowledge_entry 表。
 * 本平台是知识库的管理与展示面，底层上下文存储定位在 OpenViking；
 * sourceType 取值：手动 / 任务沉淀 / Vika 回流（仅标注来源，不声称双向同步）。
 */
public class KnowledgeEntry {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private String title;
    private String category;
    private String content;
    private String sourceType;
    private Integer sourceEmployeeId;
    private Integer sourceTaskId;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date updateTime;
    // 展示字段
    private String sourceEmployeeName;
    /** 来源员工是否已归档（展示字段，JOIN 派生，Issue #51 CR 修订）：归档员工行保留，来源可解析并标注 */
    private Integer sourceEmployeeArchived;
    private String sourceTaskTitle;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getTitle() { return title; }
    public void setTitle(String title) { this.title = title; }
    public String getCategory() { return category; }
    public void setCategory(String category) { this.category = category; }
    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }
    public String getSourceType() { return sourceType; }
    public void setSourceType(String sourceType) { this.sourceType = sourceType; }
    public Integer getSourceEmployeeId() { return sourceEmployeeId; }
    public void setSourceEmployeeId(Integer sourceEmployeeId) { this.sourceEmployeeId = sourceEmployeeId; }
    public Integer getSourceTaskId() { return sourceTaskId; }
    public void setSourceTaskId(Integer sourceTaskId) { this.sourceTaskId = sourceTaskId; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public Date getUpdateTime() { return updateTime; }
    public void setUpdateTime(Date updateTime) { this.updateTime = updateTime; }
    public String getSourceEmployeeName() { return sourceEmployeeName; }
    public void setSourceEmployeeName(String sourceEmployeeName) { this.sourceEmployeeName = sourceEmployeeName; }
    public Integer getSourceEmployeeArchived() { return sourceEmployeeArchived; }
    public void setSourceEmployeeArchived(Integer sourceEmployeeArchived) { this.sourceEmployeeArchived = sourceEmployeeArchived; }
    public String getSourceTaskTitle() { return sourceTaskTitle; }
    public void setSourceTaskTitle(String sourceTaskTitle) { this.sourceTaskTitle = sourceTaskTitle; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
