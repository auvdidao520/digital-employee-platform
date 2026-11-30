package com.auv.dep.service.impl;

import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

@Service
public class UserServiceImpl implements UserService {

    @Autowired
    private SysUserMapper sysUserMapper;

    @Override
    public SysUser login(String username, String password) {
        if (username == null || password == null) {
            return null;
        }
        SysUser user = sysUserMapper.findByUsername(username.trim());
        if (user != null && user.getPassword().equals(password)) {
            user.setPassword(null); // 不把密码带出 Service 层
            return user;
        }
        return null;
    }
}
