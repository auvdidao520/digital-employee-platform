package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.ScheduleService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import java.util.Map;

/** 定时任务看板（总纲 #32 PR-B）：页面路由 + 定义管理与执行历史 API（/api/schedules） */
@Controller
public class ScheduleController {

    @Autowired
    private ScheduleService scheduleService;

    @GetMapping("/board/schedules")
    public String page() {
        return "schedules";
    }

    @GetMapping("/api/schedules")
    @ResponseBody
    public ApiResult list(HttpSession session) {
        return ApiResult.ok(scheduleService.list(spaceId(session)));
    }

    @PostMapping("/api/schedules")
    @ResponseBody
    public ApiResult create(@RequestBody ScheduledTask schedule, HttpSession session) {
        try {
            return ApiResult.ok(scheduleService.create(spaceId(session), schedule));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @PutMapping("/api/schedules/{id}")
    @ResponseBody
    public ApiResult update(@PathVariable Integer id, @RequestBody ScheduledTask schedule,
                            HttpSession session) {
        schedule.setId(id);
        try {
            ScheduledTask saved = scheduleService.update(spaceId(session), schedule);
            return saved == null ? ApiResult.fail("定时任务不存在：" + id) : ApiResult.ok(saved);
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @DeleteMapping("/api/schedules/{id}")
    @ResponseBody
    public ApiResult delete(@PathVariable Integer id, HttpSession session) {
        return scheduleService.delete(spaceId(session), id)
                ? ApiResult.ok() : ApiResult.fail("定时任务不存在：" + id);
    }

    @PostMapping("/api/schedules/{id}/toggle")
    @ResponseBody
    public ApiResult toggle(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                            HttpSession session) {
        Object enabled = body.get("enabled");
        if (enabled == null) {
            return ApiResult.fail("缺少 enabled 参数");
        }
        try {
            ScheduledTask s = scheduleService.toggle(spaceId(session), id,
                    Boolean.parseBoolean(String.valueOf(enabled)));
            return s == null ? ApiResult.fail("定时任务不存在：" + id) : ApiResult.ok(s);
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @GetMapping("/api/schedules/{id}/runs")
    @ResponseBody
    public ApiResult runs(@PathVariable Integer id, HttpSession session) {
        return ApiResult.ok(scheduleService.runs(spaceId(session), id));
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
