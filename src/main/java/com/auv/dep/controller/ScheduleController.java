package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.ScheduledTask;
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
    public ApiResult list() {
        return ApiResult.ok(scheduleService.list());
    }

    @PostMapping("/api/schedules")
    @ResponseBody
    public ApiResult create(@RequestBody ScheduledTask schedule) {
        try {
            return ApiResult.ok(scheduleService.create(schedule));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @PutMapping("/api/schedules/{id}")
    @ResponseBody
    public ApiResult update(@PathVariable Integer id, @RequestBody ScheduledTask schedule) {
        schedule.setId(id);
        try {
            ScheduledTask saved = scheduleService.update(schedule);
            return saved == null ? ApiResult.fail("定时任务不存在：" + id) : ApiResult.ok(saved);
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @DeleteMapping("/api/schedules/{id}")
    @ResponseBody
    public ApiResult delete(@PathVariable Integer id) {
        return scheduleService.delete(id) ? ApiResult.ok() : ApiResult.fail("定时任务不存在：" + id);
    }

    @PostMapping("/api/schedules/{id}/toggle")
    @ResponseBody
    public ApiResult toggle(@PathVariable Integer id, @RequestBody Map<String, Object> body) {
        Object enabled = body.get("enabled");
        if (enabled == null) {
            return ApiResult.fail("缺少 enabled 参数");
        }
        ScheduledTask s = scheduleService.toggle(id, Boolean.parseBoolean(String.valueOf(enabled)));
        return s == null ? ApiResult.fail("定时任务不存在：" + id) : ApiResult.ok(s);
    }

    @GetMapping("/api/schedules/{id}/runs")
    @ResponseBody
    public ApiResult runs(@PathVariable Integer id) {
        return ApiResult.ok(scheduleService.runs(id));
    }
}
