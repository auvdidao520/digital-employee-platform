package com.auv.dep.service;

import com.auv.dep.entity.OpsAuditLog;

import java.util.List;
import java.util.Map;

/**
 * 运营服务（Issue #30）：平台管理员的运营控制台。
 * 硬边界——本服务只产出元数据与聚合数（账号、空间规模、任务量、运行健康），
 * 不读取任何空间内容（会话、任务详情、留言、知识库正文、绩效明细、员工配置）。
 * 管理员的每个动作（停用/启用/重置密码/改设置）都落一条 ops_audit_log。
 */
public interface OpsService {

    /** 配置键：开放注册开关（sys_config） */
    String CONFIG_REGISTRATION_OPEN = "registration_open";

    /** 运营总览：注册用户数、个人空间数、今日活跃、数字员工数、任务总量、近 7 日任务量趋势、服务状态 */
    Map<String, Object> overview();

    /** 空间列表：每个空间主人一行，只有规模聚合（员工数、任务数、最近活跃），没有内容 */
    List<Map<String, Object>> spaces();

    /** 账号列表（可按账号/姓名关键词与状态筛选）：账号元数据（不含密码），含注册时间与最近活跃 */
    List<Map<String, Object>> accounts(String keyword, String status);

    /** 停用/启用账号（落审计）；运营管理员账号不可停用。返回是否生效 */
    boolean setAccountStatus(Integer accountId, boolean enabled, String operator);

    /** 重置密码为默认 123456 并标记须改密（落审计）；返回是否生效 */
    boolean resetPassword(Integer accountId, String operator);

    /** 审计日志（最近 100 条，只读） */
    List<OpsAuditLog> auditLogs();

    /** 运行监控：应用与数据库连通性自检、Vika 同步开关、定时任务最近执行记录（全部真实来源） */
    Map<String, Object> monitor();

    /** 系统设置（当前仅开放注册开关一个真功能） */
    Map<String, Object> settings();

    /** 修改开放注册开关（落审计） */
    void setRegistrationOpen(boolean open, String operator);

    /** 开放注册是否开启（注册接口据此放行/拒绝） */
    boolean isRegistrationOpen();
}
