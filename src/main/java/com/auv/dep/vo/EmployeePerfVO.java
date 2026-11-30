package com.auv.dep.vo;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.PerformanceRecord;

import java.util.List;

/** 个人绩效：员工信息 + 最新一条记录（五维画像） + 历史综合分趋势 */
public class EmployeePerfVO {
    private DigitalEmployee employee;
    private PerformanceRecord latest;
    private List<Double> trend;

    public DigitalEmployee getEmployee() { return employee; }
    public void setEmployee(DigitalEmployee employee) { this.employee = employee; }
    public PerformanceRecord getLatest() { return latest; }
    public void setLatest(PerformanceRecord latest) { this.latest = latest; }
    public List<Double> getTrend() { return trend; }
    public void setTrend(List<Double> trend) { this.trend = trend; }
}
