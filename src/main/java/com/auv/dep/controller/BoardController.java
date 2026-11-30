package com.auv.dep.controller;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/**
 * 看板区页面路由（总纲 #32）：看板为次级入口，会话仍是首页。
 * 本控制器先落员工工作状态看板（PR-A / Issue #33），其余看板由各自 PR 增补。
 */
@Controller
public class BoardController {

    /** 员工工作状态看板：全员当前状态、正在做的任务与负载 */
    @GetMapping("/board/employees")
    public String employeeBoard() {
        return "employee-board";
    }
}
