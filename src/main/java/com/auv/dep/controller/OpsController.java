package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.OpsService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;

/**
 * 运营控制台（Issue #30）：左侧分区导航（总览/账号管理/空间管理/运行监控/审计日志/系统设置）
 * + 接口组 /api/ops/*。访问控制在 OpsInterceptor：仅 OPS_ADMIN 账号可达，普通账号访问接口返回 403。
 * 接口只出元数据与聚合，空间内容没有任何读取路径。
 */
@Controller
public class OpsController {

    @Autowired
    private OpsService opsService;

    // ---------- 页面（分区导航） ----------

    @GetMapping("/ops")
    public String overviewPage() {
        return "ops";
    }

    @GetMapping("/ops/accounts")
    public String accountsPage() {
        return "ops-accounts";
    }

    @GetMapping("/ops/spaces")
    public String spacesPage() {
        return "ops-spaces";
    }

    @GetMapping("/ops/monitor")
    public String monitorPage() {
        return "ops-monitor";
    }

    @GetMapping("/ops/audit")
    public String auditPage() {
        return "ops-audit";
    }

    @GetMapping("/ops/settings")
    public String settingsPage() {
        return "ops-settings";
    }

    // ---------- 接口 ----------

    @GetMapping("/api/ops/overview")
    @ResponseBody
    public ApiResult overview() {
        return ApiResult.ok(opsService.overview());
    }

    @GetMapping("/api/ops/spaces")
    @ResponseBody
    public ApiResult spaces() {
        return ApiResult.ok(opsService.spaces());
    }

    @GetMapping("/api/ops/accounts")
    @ResponseBody
    public ApiResult accounts(@RequestParam(required = false) String keyword,
                              @RequestParam(required = false) String status) {
        return ApiResult.ok(opsService.accounts(keyword, status));
    }

    @PostMapping("/api/ops/accounts/{id}/status")
    @ResponseBody
    public ApiResult setStatus(@PathVariable Integer id, @RequestParam boolean enabled,
                               HttpSession session) {
        boolean ok = opsService.setAccountStatus(id, enabled, operator(session));
        return ok ? ApiResult.ok() : ApiResult.fail("操作失败：账号不存在或运营管理员账号不可停用");
    }

    @PostMapping("/api/ops/accounts/{id}/reset-password")
    @ResponseBody
    public ApiResult resetPassword(@PathVariable Integer id, HttpSession session) {
        boolean ok = opsService.resetPassword(id, operator(session));
        return ok ? ApiResult.ok() : ApiResult.fail("操作失败：账号不存在");
    }

    @GetMapping("/api/ops/audit")
    @ResponseBody
    public ApiResult audit() {
        return ApiResult.ok(opsService.auditLogs());
    }

    @GetMapping("/api/ops/monitor")
    @ResponseBody
    public ApiResult monitor() {
        return ApiResult.ok(opsService.monitor());
    }

    @GetMapping("/api/ops/settings")
    @ResponseBody
    public ApiResult settings() {
        return ApiResult.ok(opsService.settings());
    }

    @PostMapping("/api/ops/settings/registration")
    @ResponseBody
    public ApiResult setRegistration(@RequestParam boolean open, HttpSession session) {
        opsService.setRegistrationOpen(open, operator(session));
        return ApiResult.ok(opsService.settings());
    }

    private String operator(HttpSession session) {
        Object user = session.getAttribute("loginUser");
        return user instanceof SysUser ? ((SysUser) user).getUsername() : "unknown";
    }
}
