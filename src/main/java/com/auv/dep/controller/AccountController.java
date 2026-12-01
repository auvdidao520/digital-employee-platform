package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpSession;
import java.util.Map;

/**
 * 自助改密（Issue #49）：must_change_pwd 此前只写不读，运营重置后账号可长期用默认口令登录。
 * 本控制器提供改密页与改密接口；「未改密不得进入业务面」由 LoginInterceptor 按请求复查强制。
 * 改密成功即清标记并递增 pwd_version（Issue #48），当前会话一并注销，须用新密码重新登录。
 */
@Controller
public class AccountController {

    @Autowired
    private UserService userService;

    @GetMapping("/change-password")
    public String changePasswordPage() {
        return "change-password";
    }

    /** 改密：body {oldPassword, newPassword} */
    @PostMapping("/api/account/change-password")
    @ResponseBody
    public ApiResult changePassword(@RequestBody Map<String, Object> body, HttpSession session) {
        SysUser user = (SysUser) session.getAttribute("loginUser");
        if (user == null) {
            return ApiResult.fail("未登录");
        }
        String oldPassword = body.get("oldPassword") == null ? null : String.valueOf(body.get("oldPassword"));
        String newPassword = body.get("newPassword") == null ? null : String.valueOf(body.get("newPassword"));
        String error = userService.changePassword(user.getId(), oldPassword, newPassword);
        if (error != null) {
            return ApiResult.fail(error);
        }
        // pwd_version 已递增，本会话快照随之失效；主动注销并要求以新密码重新登录
        session.invalidate();
        return ApiResult.ok("密码已修改，请使用新密码重新登录");
    }
}
