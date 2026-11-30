package com.auv.dep.service.impl;

import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class UserServiceImpl implements UserService {

    @Autowired
    private SysUserMapper sysUserMapper;

    @Autowired
    private OpsService opsService;

    @Override
    public SysUser login(String username, String password) {
        if (username == null || password == null) {
            return null;
        }
        SysUser user = sysUserMapper.findByUsername(username.trim());
        if (user == null || !user.getPassword().equals(password)) {
            return null;
        }
        // 停用拦截（Issue #30）：运营停用的账号即使密码正确也不可登录
        if (SysUser.STATUS_DISABLED.equals(user.getStatus())) {
            return null;
        }
        sysUserMapper.updateLastLogin(user.getId());
        user.setPassword(null); // 不把密码带出 Service 层
        return user;
    }

    @Override
    public boolean isDisabled(String username) {
        if (username == null) {
            return false;
        }
        SysUser user = sysUserMapper.findByUsername(username.trim());
        return user != null && SysUser.STATUS_DISABLED.equals(user.getStatus());
    }

    @Override
    @Transactional
    public String register(String username, String password, String realName) {
        // 开放注册开关（Issue #30 系统设置）：关闭时注册接口直接拒绝
        if (!opsService.isRegistrationOpen()) {
            return "注册已关闭，请联系平台运营";
        }
        if (username == null || username.trim().isEmpty()
                || password == null || password.trim().isEmpty()) {
            return "账号与密码不能为空";
        }
        String name = username.trim();
        // 服务端字段校验（Issue #46 纵深防线）：账号名走字符白名单，姓名拒绝尖括号等
        // 可用于构造 HTML 的字符——前端已全站转义，这里保证脏数据不进库
        if (!name.matches("[A-Za-z0-9_.\\-]{3,50}")) {
            return "账号须为 3–50 位字母、数字、下划线、点或短横线";
        }
        if (realName != null && !realName.trim().isEmpty()) {
            String rn = realName.trim();
            if (rn.length() > 50 || rn.chars().anyMatch(ch -> "<>&\"'".indexOf(ch) >= 0)) {
                return "姓名不合法（长度 ≤50 且不含 < > & 引号）";
            }
        }
        if (sysUserMapper.findByUsername(name) != null) {
            return "账号已存在";
        }
        SysUser user = new SysUser();
        user.setUsername(name);
        user.setPassword(password);
        user.setRealName(realName == null || realName.trim().isEmpty() ? name : realName.trim());
        user.setRole("主管");
        user.setAccountType(SysUser.TYPE_OWNER);
        user.setStatus(SysUser.STATUS_ENABLED);
        user.setMustChangePwd(0);
        sysUserMapper.insert(user);
        return null;
    }
}
