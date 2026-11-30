package com.auv.dep.controller;

import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;

/**
 * 开放注册（Issue #30）：注册开关由运营后台系统设置控制，关闭时页面提示且提交被拒。
 * 注册成功的新账号是空间主人（OWNER），拥有自己的个人空间。
 */
@Controller
public class RegisterController {

    @Autowired
    private UserService userService;

    @Autowired
    private OpsService opsService;

    @GetMapping("/register")
    public String registerPage(Model model) {
        model.addAttribute("registrationOpen", opsService.isRegistrationOpen());
        return "register";
    }

    @PostMapping("/register")
    public String doRegister(@RequestParam String username,
                             @RequestParam String password,
                             @RequestParam(required = false) String realName,
                             Model model) {
        String error = userService.register(username, password, realName);
        if (error != null) {
            model.addAttribute("error", error);
            model.addAttribute("registrationOpen", opsService.isRegistrationOpen());
            return "register";
        }
        model.addAttribute("msg", "注册成功，请登录");
        return "login";
    }
}
