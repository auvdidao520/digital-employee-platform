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
import java.util.regex.Pattern;

@Controller
public class TaskController {
    private static final Pattern REQUEST_ID = Pattern.compile(
            "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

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
        // 最小入参校验（Issue #53）：title 必填，避免空标题打到数据库 NOT NULL 约束穿透为 500
        if (task == null || task.getTitle() == null || task.getTitle().trim().isEmpty()) {
            return ApiResult.fail("任务标题不能为空");
        }
        // 发布提交编号（Issue #429）：可选，带了就必须是前端生成的 UUID，
        // 回执丢失时凭同一编号重试取回原工单；格式不对直接拒绝，不落单
        if (task.getRequestId() != null && !REQUEST_ID.matcher(task.getRequestId()).matches()) {
            return ApiResult.fail("发布编号格式不正确");
        }
        SysUser user = (SysUser) session.getAttribute("loginUser");
        try {
            return ApiResult.ok(taskService.create(task, user.getId()));
        } catch (com.auv.dep.common.TaskInputException | com.auv.dep.common.TaskStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    @PostMapping("/api/tasks/{id}/dispatch")
    @ResponseBody
    public ApiResult dispatch(@PathVariable Integer id, HttpSession session) {
        try {
            return ApiResult.ok(taskService.dispatch(spaceId(session), id));
        } catch (com.auv.dep.common.TaskInputException | com.auv.dep.common.TaskStateException e) {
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
            return ApiResult.ok(taskService.assign(spaceId(session), id, Integer.valueOf(String.valueOf(employeeId))));
        } catch (com.auv.dep.common.TaskInputException | com.auv.dep.common.TaskStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 手动同步 Vika 执行记录（契约补充，Issue #14）：回收该任务在 Vika 侧的执行回复并对齐状态 */
    @PostMapping("/api/tasks/{id}/sync-vika")
    @ResponseBody
    public ApiResult syncVika(@PathVariable Integer id, HttpSession session) {
        // 与 detail 同口径（Issue #53）：任务不存在先返回业务错误，不把同步服务的说明文案当成功
        com.auv.dep.vo.TaskDetailVO detail = taskService.detail(spaceId(session), id);
        if (detail == null) {
            return ApiResult.fail("任务不存在：" + id);
        }
        try {
            if (detail.getTask().getNativeStage() != null) return ApiResult.fail("原生工单不使用旧网关同步");
            // Issue #282：同步实际失败必须返回业务失败，不能只在 data 文字里说明；
            // 已回收/仍在等待返回结构化结果（data.state + data.message），调用方不靠解析字符串区分三态
            VikaSyncService.SyncResult result = vikaSyncService.syncTask(id);
            if (result.getState() == VikaSyncService.SyncState.FAILED) {
                return ApiResult.fail(result.getMessage());
            }
            return ApiResult.ok(result);
        } catch (com.auv.dep.common.TaskInputException | com.auv.dep.common.TaskStateException e) {
            return ApiResult.fail(e.getMessage());
        }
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
            return ApiResult.ok(taskService.changeStatus(spaceId(session), id, action, businessScore, deliverable, assigneeId));
        } catch (com.auv.dep.common.TaskInputException | com.auv.dep.common.TaskStateException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 协作留言：body {content, requestId?}，作者和编号归属取登录用户 */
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
        Object requestId = body.get("requestId");
        if (requestId != null && (!(requestId instanceof String)
                || !REQUEST_ID.matcher((String) requestId).matches())) {
            return ApiResult.fail("留言编号格式不正确");
        }
        String requestKey = requestId == null ? null : user.getId() + ":" + requestId;
        try {
            return ApiResult.ok(taskService.addComment(spaceId(session), id, author, content.trim(), requestKey));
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
            com.auv.dep.vo.TaskDetailVO detail = taskService.detail(spaceId(session), id);
            if (detail != null && detail.getTask().getNativeStage() != null) return ApiResult.fail("原生工单执行记录仅由系统生成，请使用协作留言");
            return ApiResult.ok(taskService.addStep(spaceId(session), id, content.trim()));
        } catch (com.auv.dep.common.TaskInputException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
