package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.service.PerformanceService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
public class PerformanceController {

    @Autowired
    private PerformanceService performanceService;

    @GetMapping("/performance")
    public String page() {
        return "performance";
    }

    @GetMapping("/api/performance/ranking")
    @ResponseBody
    public ApiResult ranking() {
        return ApiResult.ok(performanceService.ranking());
    }

    @GetMapping("/api/performance/employee/{id}")
    @ResponseBody
    public ApiResult employee(@PathVariable Integer id) {
        return ApiResult.ok(performanceService.employeePerf(id));
    }
}
