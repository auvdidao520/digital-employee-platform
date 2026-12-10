package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.KnowledgeService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import java.util.Map;

/** 知识库看板（总纲 #32 PR-C）：页面路由 + 条目与沉淀 API（/api/knowledge） */
@Controller
public class KnowledgeController {

    @Autowired
    private KnowledgeService knowledgeService;

    @GetMapping("/board/knowledge")
    public String page() {
        return "knowledge";
    }

    @GetMapping("/api/knowledge")
    @ResponseBody
    public ApiResult list(@RequestParam(required = false) String category,
                          @RequestParam(required = false) String keyword,
                          HttpSession session) {
        return ApiResult.ok(knowledgeService.list(spaceId(session), category, keyword));
    }

    @GetMapping("/api/knowledge/categories")
    @ResponseBody
    public ApiResult categories(HttpSession session) {
        return ApiResult.ok(knowledgeService.categories(spaceId(session)));
    }

    @GetMapping("/api/knowledge/{id}")
    @ResponseBody
    public ApiResult get(@PathVariable Integer id, HttpSession session) {
        KnowledgeEntry e = knowledgeService.get(spaceId(session), id);
        return e == null ? ApiResult.fail("知识条目不存在：" + id) : ApiResult.ok(e);
    }

    @PostMapping("/api/knowledge")
    @ResponseBody
    public ApiResult create(@RequestBody KnowledgeEntry entry, HttpSession session) {
        try {
            return ApiResult.ok(knowledgeService.createManual(spaceId(session), entry));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @PostMapping("/api/knowledge/from-task/{taskId}")
    @ResponseBody
    public ApiResult fromTask(@PathVariable Integer taskId,
                              @RequestBody(required = false) Map<String, Object> body,
                              HttpSession session) {
        String title = body == null ? null : (String) body.get("title");
        String category = body == null ? null : (String) body.get("category");
        try {
            return ApiResult.ok(knowledgeService.depositFromTask(spaceId(session), taskId, title, category));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
