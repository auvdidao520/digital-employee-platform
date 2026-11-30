package com.auv.dep.service;

import com.auv.dep.entity.SysUser;

public interface UserService {
    /** 登录校验：账号密码匹配返回用户，否则返回 null */
    SysUser login(String username, String password);
}
