package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.PerformanceService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;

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
    public ApiResult ranking(HttpSession session) {
        return ApiResult.ok(performanceService.ranking(spaceId(session)));
    }

    @GetMapping("/api/performance/employee/{id}")
    @ResponseBody
    public ApiResult employee(@PathVariable Integer id, HttpSession session) {
        return ApiResult.ok(performanceService.employeePerf(spaceId(session), id));
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
