package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaSyncService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import java.util.Map;

@Controller
public class TaskController {

    @Autowired
    private TaskService taskService;

    @Autowired
    private VikaSyncService vikaSyncService;

    @GetMapping("/chat")
    public String chatPage() {
        return "chat";
    }

    @GetMapping("/task/list")
    public String page() {
        return "tasks";
    }

    @GetMapping("/task/detail/{id}")
    public String detailPage(@PathVariable Integer id, Model model) {
        model.addAttribute("taskId", id);
        return "task-detail";
    }

    @GetMapping("/api/tasks")
    @ResponseBody
    public ApiResult list(@RequestParam(required = false) String status,
                          @RequestParam(required = false) Integer employeeId,
                          HttpSession session) {
        return ApiResult.ok(taskService.list(spaceId(session),
                status == null || status.isEmpty() ? null : status, employeeId));
    }

    @GetMapping("/api/tasks/{id}")
    @ResponseBody
    public ApiResult detail(@PathVariable Integer id, HttpSession session) {
        Object vo = taskService.detail(spaceId(session), id);
        return vo == null ? ApiResult.fail("任务不存在：" + id) : ApiResult.ok(vo);
    }

    @PostMapping("/api/tasks")
    @ResponseBody
    public ApiResult create(@RequestBody Task task, HttpSession session) {
        SysUser user = (SysUser) session.getAttribute("loginUser");
        return ApiResult.ok(taskService.create(task, user.getId()));
    }

    @PostMapping("/api/tasks/{id}/dispatch")
    @ResponseBody
    public ApiResult dispatch(@PathVariable Integer id, HttpSession session) {
        try {
            return ApiResult.ok(taskService.dispatch(spaceId(session), id));
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 手动指派（契约补充，Issue #24）：body {employeeId}，把待派发任务直接指派给指定智能体 */
    @PostMapping("/api/tasks/{id}/assign")
    @ResponseBody
    public ApiResult assign(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                            HttpSession session) {
        try {
            Object employeeId = body.get("employeeId");
            if (employeeId == null) {
                return ApiResult.fail("缺少 employeeId");
            }
            return ApiResult.ok(taskService.assign(spaceId(session), id,
                    Integer.valueOf(String.valueOf(employeeId))));
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 手动同步 Vika 执行记录（契约补充，Issue #14）：回收该任务在 Vika 侧的执行回复并对齐状态 */
    @PostMapping("/api/tasks/{id}/sync-vika")
    @ResponseBody
    public ApiResult syncVika(@PathVariable Integer id, HttpSession session) {
        // 先按空间校验任务归属，跨空间与不存在一致拒绝，不触发任何同步动作（Issue #64）
        if (taskService.detail(spaceId(session), id) == null) {
            return ApiResult.fail("任务不存在：" + id);
        }
        return ApiResult.ok(vikaSyncService.syncTask(id));
    }

    /** 状态流转：body {action, businessScore?, deliverable?, assigneeId?} */
    @PostMapping("/api/tasks/{id}/status")
    @ResponseBody
    public ApiResult changeStatus(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                                  HttpSession session) {
        try {
            String action = (String) body.get("action");
            Double businessScore = body.get("businessScore") == null
                    ? null : Double.valueOf(String.valueOf(body.get("businessScore")));
            String deliverable = (String) body.get("deliverable");
            Integer assigneeId = body.get("assigneeId") == null
                    ? null : Integer.valueOf(String.valueOf(body.get("assigneeId")));
            return ApiResult.ok(taskService.changeStatus(spaceId(session), id, action,
                    businessScore, deliverable, assigneeId));
        } catch (IllegalArgumentException | IllegalStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 协作留言：body {content}，作者取登录用户 */
    @PostMapping("/api/tasks/{id}/comments")
    @ResponseBody
    public ApiResult addComment(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                                HttpSession session) {
        SysUser user = (SysUser) session.getAttribute("loginUser");
        String author = user.getRealName() == null ? user.getUsername() : user.getRealName();
        String content = (String) body.get("content");
        if (content == null || content.trim().isEmpty()) {
            return ApiResult.fail("留言内容不能为空");
        }
        try {
            return ApiResult.ok(taskService.addComment(spaceId(session), id, author, content.trim()));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 追加执行步骤：body {content} */
    @PostMapping("/api/tasks/{id}/steps")
    @ResponseBody
    public ApiResult addStep(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                             HttpSession session) {
        String content = (String) body.get("content");
        if (content == null || content.trim().isEmpty()) {
            return ApiResult.fail("步骤内容不能为空");
        }
        try {
            return ApiResult.ok(taskService.addStep(spaceId(session), id, content.trim()));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
