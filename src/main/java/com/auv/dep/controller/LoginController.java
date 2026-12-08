package com.auv.dep.controller;

import com.auv.dep.entity.SysUser;
import com.auv.dep.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;

import javax.servlet.http.HttpSession;

@Controller
public class LoginController {

    @Autowired
    private UserService userService;

    @GetMapping("/login")
    public String loginPage() {
        return "login";
    }

    @PostMapping("/login")
    public String doLogin(@RequestParam String username,
                          @RequestParam String password,
                          HttpSession session, Model model) {
        SysUser user = userService.login(username, password);
        if (user == null) {
            model.addAttribute("error", userService.isDisabled(username)
                    ? "账号已停用，请联系平台运营" : "账号或密码不正确");
            return "login";
        }
        session.setAttribute("loginUser", user);
        // 密码版本快照（Issue #48）：拦截器按请求与库中版本比对，停用/重置后旧会话即失效
        session.setAttribute(com.auv.dep.interceptor.LoginInterceptor.PWD_VERSION_ATTR,
                user.getPwdVersion() == null ? 0 : user.getPwdVersion());
        // 须改密账号先落地改密页（Issue #49）；拦截器也会按请求复查强制，落点只是第一跳
        if (user.getMustChangePwd() != null && user.getMustChangePwd() == 1) {
            return "redirect:/change-password";
        }
        // 运营管理员落地运营后台，不进入任何个人空间（Issue #30）
        return SysUser.TYPE_OPS_ADMIN.equals(user.getAccountType())
                ? "redirect:/ops" : "redirect:/chat";
    }

    @GetMapping("/logout")
    public String logout(HttpSession session) {
        session.invalidate();
        return "redirect:/login";
    }
}
