package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 评分规则（五维权重 + QLExpress 公式），对应 score_rule 表，单行配置 */
public class ScoreRule {
    private Integer id;
    private Integer weightQuality;
    private Integer weightEfficiency;
    private Integer weightBusiness;
    private Integer weightCompliance;
    private Integer weightCost;
    /** QLExpress 表达式，变量：quality/efficiency/business/compliance/cost 与 wq/we/wb/wc/wo */
    private String formula;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date updateTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public Integer getWeightQuality() { return weightQuality; }
    public void setWeightQuality(Integer weightQuality) { this.weightQuality = weightQuality; }
    public Integer getWeightEfficiency() { return weightEfficiency; }
    public void setWeightEfficiency(Integer weightEfficiency) { this.weightEfficiency = weightEfficiency; }
    public Integer getWeightBusiness() { return weightBusiness; }
    public void setWeightBusiness(Integer weightBusiness) { this.weightBusiness = weightBusiness; }
    public Integer getWeightCompliance() { return weightCompliance; }
    public void setWeightCompliance(Integer weightCompliance) { this.weightCompliance = weightCompliance; }
    public Integer getWeightCost() { return weightCost; }
    public void setWeightCost(Integer weightCost) { this.weightCost = weightCost; }
    public String getFormula() { return formula; }
    public void setFormula(String formula) { this.formula = formula; }
    public Date getUpdateTime() { return updateTime; }
    public void setUpdateTime(Date updateTime) { this.updateTime = updateTime; }
}
