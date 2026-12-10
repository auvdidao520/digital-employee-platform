package com.auv.dep.vo;

/** 绩效排行榜一行：员工最新一条绩效记录的五维分与综合分 */
public class RankingVO {
    private Integer employeeId;
    private String employeeName;
    private String employeeRole;
    /** 员工是否已归档（软删除，Issue #51 CR 修订）：归档员工以归档身份保留在排行榜，展示层据此标注 */
    private Integer employeeArchived;
    private Double qualityScore;
    private Double efficiencyScore;
    private Double businessScore;
    private Double complianceScore;
    private Double costScore;
    private Double totalScore;

    public Integer getEmployeeId() { return employeeId; }
    public void setEmployeeId(Integer employeeId) { this.employeeId = employeeId; }
    public String getEmployeeName() { return employeeName; }
    public void setEmployeeName(String employeeName) { this.employeeName = employeeName; }
    public String getEmployeeRole() { return employeeRole; }
    public void setEmployeeRole(String employeeRole) { this.employeeRole = employeeRole; }
    public Integer getEmployeeArchived() { return employeeArchived; }
    public void setEmployeeArchived(Integer employeeArchived) { this.employeeArchived = employeeArchived; }
    public Double getQualityScore() { return qualityScore; }
    public void setQualityScore(Double qualityScore) { this.qualityScore = qualityScore; }
    public Double getEfficiencyScore() { return efficiencyScore; }
    public void setEfficiencyScore(Double efficiencyScore) { this.efficiencyScore = efficiencyScore; }
    public Double getBusinessScore() { return businessScore; }
    public void setBusinessScore(Double businessScore) { this.businessScore = businessScore; }
    public Double getComplianceScore() { return complianceScore; }
    public void setComplianceScore(Double complianceScore) { this.complianceScore = complianceScore; }
    public Double getCostScore() { return costScore; }
    public void setCostScore(Double costScore) { this.costScore = costScore; }
    public Double getTotalScore() { return totalScore; }
    public void setTotalScore(Double totalScore) { this.totalScore = totalScore; }
}
