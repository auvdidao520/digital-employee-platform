package com.auv.dep.vo;

/** Router 派单结果：被派员工与派单理由（理由同时写入任务执行步骤留痕） */
public class DispatchResultVO {
    private Integer employeeId;
    private String employeeName;
    private String reason;
    private Double routerScore;

    public Integer getEmployeeId() { return employeeId; }
    public void setEmployeeId(Integer employeeId) { this.employeeId = employeeId; }
    public String getEmployeeName() { return employeeName; }
    public void setEmployeeName(String employeeName) { this.employeeName = employeeName; }
    public String getReason() { return reason; }
    public void setReason(String reason) { this.reason = reason; }
    public Double getRouterScore() { return routerScore; }
    public void setRouterScore(Double routerScore) { this.routerScore = routerScore; }
}
