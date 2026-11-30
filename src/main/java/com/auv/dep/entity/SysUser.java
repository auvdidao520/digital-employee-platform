package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 系统用户，对应 sys_user 表。账号类型（Issue #30）：OWNER 空间主人 / OPS_ADMIN 平台运营管理员 */
public class SysUser {

    /** 账号类型：空间主人（产品内唯一用户类） */
    public static final String TYPE_OWNER = "OWNER";
    /** 账号类型：平台运营管理员（产品外运营面，看量不看内容） */
    public static final String TYPE_OPS_ADMIN = "OPS_ADMIN";
    /** 账号状态：启用 */
    public static final String STATUS_ENABLED = "启用";
    /** 账号状态：停用（不可登录） */
    public static final String STATUS_DISABLED = "停用";

    private Integer id;
    private String username;
    private String password;
    private String realName;
    private String role;
    private String accountType;
    private String status;
    /** 须改密标记（运营重置密码后置 1，Issue #30） */
    private Integer mustChangePwd;
    /** 密码版本（Issue #48）：停用/启用/重置时递增，登录时快照进会话，拦截器按请求比对，不一致即强制下线 */
    private Integer pwdVersion;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date lastLoginTime;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm", timezone = "GMT+8")
    private Date createTime;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getPassword() { return password; }
    public void setPassword(String password) { this.password = password; }
    public String getRealName() { return realName; }
    public void setRealName(String realName) { this.realName = realName; }
    public String getRole() { return role; }
    public void setRole(String role) { this.role = role; }
    public String getAccountType() { return accountType; }
    public void setAccountType(String accountType) { this.accountType = accountType; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public Integer getMustChangePwd() { return mustChangePwd; }
    public void setMustChangePwd(Integer mustChangePwd) { this.mustChangePwd = mustChangePwd; }
    public Integer getPwdVersion() { return pwdVersion; }
    public void setPwdVersion(Integer pwdVersion) { this.pwdVersion = pwdVersion; }
    public Date getLastLoginTime() { return lastLoginTime; }
    public void setLastLoginTime(Date lastLoginTime) { this.lastLoginTime = lastLoginTime; }
    public Date getCreateTime() { return createTime; }
    public void setCreateTime(Date createTime) { this.createTime = createTime; }
}
