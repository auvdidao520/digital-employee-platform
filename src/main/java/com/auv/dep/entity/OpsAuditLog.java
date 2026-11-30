package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 运营审计日志（Issue #30）：只记录平台管理员的运营动作，对应 ops_audit_log 表 */
public class OpsAuditLog {
    private Integer id;
    private String operator;
    private String action;
    private String target;
    private String result;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm:ss", timezone = "GMT+8")
    private Date createTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getOperator() { return operator; }
    public void setOperator(String operator) { this.operator = operator; }
    public String getAction() { return action; }
    public void setAction(String action) { this.action = action; }
    public String getTarget() { return target; }
    public void setTarget(String target) { this.target = target; }
    public String getResult() { return result; }
    public void setResult(String result) { this.result = result; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
}
