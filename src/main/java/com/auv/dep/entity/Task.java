package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.Date;

/** 协作任务，对应 task 表 */
public class Task {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private String title;
    private String content;
    /** 优先级：高 / 中 / 低 */
    private String priority;
    /** 状态：待派发 / 待接单 / 执行中 / 待审核 / 已完成 */
    private String status;
    private Integer creatorId;
    private Integer assigneeId;
    /** 本任务需要的技能，Router 派单依据之一 */
    private String requiredSkill;
    private String deliverable;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date deadline;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date finishTime;
    /** 验收结算后的综合绩效分，未结算为 null */
    private Double score;
    /** 打回次数（绩效「质量」维度依据） */
    private Integer rejectCount;
    /** 转交次数（绩效「合规」维度依据） */
    private Integer transferCount;
    /** 下发到 Vika 后对应的会话 ID（GET /bot/v1/sessions/{id} 回流对账用）；为空 = 未下发到 Vika（Issue #14） */
    private String vikaSessionId;
    /** 本次发布的提交编号（Issue #429）：前端为同一次发布生成并在回执丢失重试时复用，
     *  只写不回显；服务端落库为 requestKey（创建人:编号）做幂等重放判定。 */
    private String requestId;
    private String requestKey;

    // 展示字段（联表查询填充，非表列）
    private String creatorName;
    private String assigneeName;
    private String assigneeRole;
    private String nativeStage;
    /** 本轮进入待审核的实际时间（状态流转时落 task.submit_time，UTC 存储），未提交为 null（Issue #275/#401） */
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date submitTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getTitle() { return title; }
    public void setTitle(String title) { this.title = title; }
    public String getContent() { return content; }
    public void setContent(String content) { this.content = content; }
    public String getPriority() { return priority; }
    public void setPriority(String priority) { this.priority = priority; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public Integer getCreatorId() { return creatorId; }
    public void setCreatorId(Integer creatorId) { this.creatorId = creatorId; }
    public Integer getAssigneeId() { return assigneeId; }
    public void setAssigneeId(Integer assigneeId) { this.assigneeId = assigneeId; }
    public String getRequiredSkill() { return requiredSkill; }
    public void setRequiredSkill(String requiredSkill) { this.requiredSkill = requiredSkill; }
    public String getDeliverable() { return deliverable; }
    public void setDeliverable(String deliverable) { this.deliverable = deliverable; }
    public Date getDeadline() { return deadline; }
    public void setDeadline(Date deadline) { this.deadline = deadline; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
    public Date getFinishTime() { return finishTime; }
    public void setFinishTime(Date finishTime) { this.finishTime = finishTime; }
    public Double getScore() { return score; }
    public void setScore(Double score) { this.score = score; }
    public Integer getRejectCount() { return rejectCount; }
    public void setRejectCount(Integer rejectCount) { this.rejectCount = rejectCount; }
    public Integer getTransferCount() { return transferCount; }
    public void setTransferCount(Integer transferCount) { this.transferCount = transferCount; }
    public String getVikaSessionId() { return vikaSessionId; }
    public void setVikaSessionId(String vikaSessionId) { this.vikaSessionId = vikaSessionId; }
    public String getCreatorName() { return creatorName; }
    public void setCreatorName(String creatorName) { this.creatorName = creatorName; }
    public String getAssigneeName() { return assigneeName; }
    public void setAssigneeName(String assigneeName) { this.assigneeName = assigneeName; }
    public String getNativeStage() { return nativeStage; }
    public void setNativeStage(String nativeStage) { this.nativeStage = nativeStage; }
    public Date getSubmitTime() { return submitTime; }
    public void setSubmitTime(Date submitTime) { this.submitTime = submitTime; }
    public String getAssigneeRole() { return assigneeRole; }
    public void setAssigneeRole(String assigneeRole) { this.assigneeRole = assigneeRole; }
    @JsonIgnore
    public String getRequestId() { return requestId; }
    // 只写属性：getter 忽略回显，setter 显式标注才会被 Jackson 当作入参（否则整属性被忽略）
    @JsonProperty("requestId")
    public void setRequestId(String requestId) { this.requestId = requestId; }
    @JsonIgnore
    public String getRequestKey() { return requestKey; }
    @JsonIgnore
    public void setRequestKey(String requestKey) { this.requestKey = requestKey; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
