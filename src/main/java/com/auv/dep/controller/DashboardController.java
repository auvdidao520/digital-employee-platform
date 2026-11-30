package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.service.DashboardService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
public class DashboardController {

    @Autowired
    private DashboardService dashboardService;

    @GetMapping("/dashboard")
    public String page() {
        return "dashboard";
    }

    @GetMapping("/api/dashboard/summary")
    @ResponseBody
    public ApiResult summary() {
        return ApiResult.ok(dashboardService.summary());
    }
}
