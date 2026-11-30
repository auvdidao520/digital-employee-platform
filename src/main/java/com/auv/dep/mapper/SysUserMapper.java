package com.auv.dep.mapper;

import com.auv.dep.entity.SysUser;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface SysUserMapper {
    SysUser findByUsername(@Param("username") String username);

    SysUser findById(Integer id);

    /** 账号列表（运营后台用）：不查 password 列，密码永不进入运营接口 */
    List<SysUser> findAllAccounts();

    /** 账号搜索（运营后台）：keyword 匹配账号或姓名（可空），status 按账号状态过滤（可空）；同样不查 password */
    List<SysUser> searchAccounts(@Param("keyword") String keyword, @Param("status") String status);

    /** 注册新账号（开放注册开启时调用） */
    int insert(SysUser user);

    /** 重置密码为默认值并置须改密标记（Issue #30） */
    int resetPassword(@Param("id") Integer id, @Param("password") String password);

    /** 只更新密码列（Issue #47 存量明文透明升级用，不动须改密标记） */
    int updatePassword(@Param("id") Integer id, @Param("password") String password);

    int countAll();

    int countByAccountType(@Param("accountType") String accountType);

    /** 今日活跃账号数（口径：last_login_time 在今天 00:00 之后，Issue #30） */
    int countLoggedInToday();

    int updateStatus(@Param("id") Integer id, @Param("status") String status);

    int updateLastLogin(Integer id);
}
