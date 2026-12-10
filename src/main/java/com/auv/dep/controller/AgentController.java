package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.AgentService;
import com.auv.dep.vo.AgentConsoleVO;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import java.util.Map;

/**
 * 智能体管理（Issue #24）：列表页/控制台页路由 + 配置、启停、测试运行 API。
 * 契约补充已同步到 Issue #1 评论。
 */
@Controller
public class AgentController {

    @Autowired
    private AgentService agentService;

    @GetMapping("/agent/list")
    public String listPage() {
        return "agents";
    }

    @GetMapping("/agent/console/{id}")
    public String consolePage(@PathVariable Integer id, Model model) {
        model.addAttribute("employeeId", id);
        return "agent-console";
    }

    @GetMapping("/api/agents")
    @ResponseBody
    public ApiResult list(HttpSession session) {
        return ApiResult.ok(agentService.listAgents(spaceId(session)));
    }

    @GetMapping("/api/agents/{id}")
    @ResponseBody
    public ApiResult console(@PathVariable Integer id, HttpSession session) {
        AgentConsoleVO vo = agentService.console(spaceId(session), id);
        return vo == null ? ApiResult.fail("智能体不存在：" + id) : ApiResult.ok(vo);
    }

    @GetMapping("/api/agents/{id}/config")
    @ResponseBody
    public ApiResult getConfig(@PathVariable Integer id, HttpSession session) {
        AgentConfig config = agentService.configOf(spaceId(session), id);
        return config == null ? ApiResult.fail("智能体不存在：" + id) : ApiResult.ok(config);
    }

    @PutMapping("/api/agents/{id}/config")
    @ResponseBody
    public ApiResult saveConfig(@PathVariable Integer id, @RequestBody AgentConfig config,
                                HttpSession session) {
        try {
            return ApiResult.ok(agentService.saveConfig(spaceId(session), id, config));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 启停切换：body {enabled: true/false} */
    @PostMapping("/api/agents/{id}/activation")
    @ResponseBody
    public ApiResult activation(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                                HttpSession session) {
        Object enabled = body.get("enabled");
        if (enabled == null) {
            return ApiResult.fail("缺少 enabled 参数");
        }
        boolean ok = agentService.setEnabled(spaceId(session), id,
                Boolean.parseBoolean(String.valueOf(enabled)));
        return ok ? ApiResult.ok() : ApiResult.fail("智能体不存在：" + id);
    }

    /** 测试运行：body {input}。平台内模拟执行，不产生真实任务（结果自带 simulated 标记） */
    @PostMapping("/api/agents/{id}/test-run")
    @ResponseBody
    public ApiResult testRun(@PathVariable Integer id, @RequestBody Map<String, Object> body,
                             HttpSession session) {
        try {
            Object input = body.get("input");
            return ApiResult.ok(agentService.testRun(spaceId(session), id,
                    input == null ? null : String.valueOf(input)));
        } catch (IllegalArgumentException e) {
            return ApiResult.fail(e.getMessage());
        }
    }

    /** 当前空间标识 = 登录空间主人账号 id（Issue #64：只信服务端会话，不接受前端提交） */
    private Integer spaceId(HttpSession session) {
        return ((SysUser) session.getAttribute("loginUser")).getId();
    }
}
