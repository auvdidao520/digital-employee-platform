package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.service.PerformanceService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
public class RuleController {

    @Autowired
    private PerformanceService performanceService;

    @GetMapping("/rules")
    public String page() {
        return "rules";
    }

    @GetMapping("/api/rules")
    @ResponseBody
    public ApiResult get() {
        return ApiResult.ok(performanceService.getRule());
    }

    @PutMapping("/api/rules")
    @ResponseBody
    public ApiResult update(@RequestBody ScoreRule rule) {
        try {
            return performanceService.updateRule(rule)
                    ? ApiResult.ok(performanceService.getRule())
                    : ApiResult.fail("保存失败");
        } catch (IllegalArgumentException e) {
            // 保存前校验未通过（Issue #54）：把具体原因回给前端，不落库
            return ApiResult.fail(e.getMessage());
        }
    }
}
