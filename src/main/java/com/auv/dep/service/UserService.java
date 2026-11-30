package com.auv.dep.service;

import com.auv.dep.entity.SysUser;

public interface UserService {
    /** 登录校验：账号密码匹配且账号未停用返回用户，否则返回 null；成功时刷新最近登录时间 */
    SysUser login(String username, String password);

    /** 账号是否存在且处于停用状态（登录页区分「密码错误」与「账号已停用」提示用） */
    boolean isDisabled(String username);

    /**
     * 开放注册（Issue #30）：注册开关关闭、账号重复或入参非法时返回错误说明，成功返回 null。
     * 新账号固定为空间主人（OWNER）、状态启用，注册即拥有自己的个人空间。
     */
    String register(String username, String password, String realName);
}
