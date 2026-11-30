package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.ScoreRule;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.PerformanceService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;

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
    public ApiResult get(HttpSession session) {
        return ApiResult.ok(performanceService.getRule(spaceId(session)));
    }

    @PutMapping("/api/rules")
    @ResponseBody
    public ApiResult update(@RequestBody ScoreRule rule, HttpSession session) {
        Integer spaceId = spaceId(session);
        return performanceService.updateRule(spaceId, rule)
                ? ApiResult.ok(performanceService.getRule(spaceId))
                : ApiResult.fail("保存失败");
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
