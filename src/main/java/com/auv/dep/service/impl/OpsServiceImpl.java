package com.auv.dep.service.impl;

import com.auv.dep.entity.JobRunLog;
import com.auv.dep.entity.OpsAuditLog;
import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.JobRunLogMapper;
import com.auv.dep.mapper.OpsAuditLogMapper;
import com.auv.dep.mapper.SysConfigMapper;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.vika.VikaProperties;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.Statement;
import java.text.SimpleDateFormat;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

@Service
public class OpsServiceImpl implements OpsService {

    /** 运营重置密码的默认值（演示口径，重置后账号被标记须改密） */
    private static final String DEFAULT_PASSWORD = "123456";

    @Autowired
    private SysUserMapper sysUserMapper;

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private TaskMapper taskMapper;

    @Autowired
    private SysConfigMapper sysConfigMapper;

    @Autowired
    private OpsAuditLogMapper auditLogMapper;

    @Autowired
    private JobRunLogMapper jobRunLogMapper;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private VikaProperties vikaProperties;

    /**
     * 口径说明（Issue #30 / #64）：
     * - 个人空间数 = OWNER 账号数（一账号一空间，空间标识即空间主人账号 id）；
     * - 今日活跃 = last_login_time 在今天的账号数（登录活跃近似，系统未做行为埋点）；
     * - 空间规模按 space_id 真实归属逐空间聚合（Issue #64 起业务数据已按空间隔离，
     *   不再使用「全部数据归给最早 OWNER」的单空间近似口径）；
     *   空间「最近活跃」取该空间任务最晚创建时间与空间主人最近登录时间的较晚者。
     * - 总览的员工/任务总量为平台口径（跨空间求和），与单空间规模是两个口径，不混用。
     */
    @Override
    public Map<String, Object> overview() {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("userCount", sysUserMapper.countAll());
        data.put("spaceCount", sysUserMapper.countByAccountType(SysUser.TYPE_OWNER));
        data.put("dailyActive", sysUserMapper.countLoggedInToday());
        data.put("employeeCount", employeeMapper.countAll());
        data.put("taskCount", taskMapper.countAll());
        data.put("serverStatus", "运行中");
        data.put("taskTrend", last7DaysTrend());
        return data;
    }

    /** 趋势日期轴与 TaskMapper.countGroupByDay 的分桶/窗口同一口径：北京时间（Issue #342），不随 JVM 默认时区漂移。 */
    private static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");

    private List<Map<String, Object>> last7DaysTrend() {
        Map<String, Integer> grouped = new LinkedHashMap<>();
        for (Map<String, Object> row : taskMapper.countGroupByDay(7)) {
            grouped.put(String.valueOf(row.get("day")), Integer.valueOf(String.valueOf(row.get("cnt"))));
        }
        List<Map<String, Object>> trend = new ArrayList<>();
        LocalDate start = LocalDate.now(BEIJING).minusDays(6);
        for (int i = 0; i < 7; i++) {
            String day = start.plusDays(i).toString();
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("date", day);
            item.put("count", grouped.getOrDefault(day, 0));
            trend.add(item);
        }
        return trend;
    }

    @Override
    public List<Map<String, Object>> spaces() {
        List<SysUser> owners = new ArrayList<>();
        for (SysUser u : sysUserMapper.findAllAccounts()) {
            if (SysUser.TYPE_OWNER.equals(u.getAccountType())) {
                owners.add(u);
            }
        }
        List<Map<String, Object>> spaces = new ArrayList<>();
        for (SysUser owner : owners) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("ownerId", owner.getId());
            item.put("ownerUsername", owner.getUsername());
            item.put("ownerName", owner.getRealName());
            item.put("accountStatus", owner.getStatus());
            // 按 space_id 真实归属逐空间计数（Issue #64）
            item.put("employeeCount", employeeMapper.countInSpace(owner.getId()));
            item.put("taskCount", taskMapper.countInSpace(owner.getId()));
            // 最近活跃先按时刻比较再统一格式化：工单时间经 UtcDateTypeHandler
            // 按 UTC 解析为 Date，登录时间同为 Date，禁止拿本地格式化串与
            // UTC 原始文本按字面比较（Issue #341）
            item.put("lastActiveTime", formatTime(laterOf(
                    taskMapper.maxCreateTimeInSpace(owner.getId()),
                    owner.getLastLoginTime())));
            spaces.add(item);
        }
        return spaces;
    }

    @Override
    public List<Map<String, Object>> accounts(String keyword, String status) {
        // 关键词按字面匹配：转义 LIKE 通配符，与知识库查询同一口径（Issue #292）
        String literalKeyword = keyword == null ? null : keyword
                .replace("!", "!!").replace("%", "!%").replace("_", "!_");
        List<Map<String, Object>> accounts = new ArrayList<>();
        for (SysUser u : sysUserMapper.searchAccounts(literalKeyword, status)) {
            accounts.add(accountView(u));
        }
        return accounts;
    }

    private Map<String, Object> accountView(SysUser u) {
        Map<String, Object> item = new LinkedHashMap<>();
        item.put("id", u.getId());
        item.put("username", u.getUsername());
        item.put("realName", u.getRealName());
        item.put("role", u.getRole());
        item.put("accountType", u.getAccountType());
        item.put("status", u.getStatus());
        item.put("mustChangePwd", u.getMustChangePwd() != null && u.getMustChangePwd() == 1);
        item.put("lastLoginTime", formatTime(u.getLastLoginTime()));
        item.put("createTime", formatTime(u.getCreateTime()));
        return item;
    }

    @Override
    @Transactional
    public boolean setAccountStatus(Integer accountId, boolean enabled, String operator) {
        if (accountId == null) {
            return false;
        }
        SysUser target = sysUserMapper.findById(accountId);
        if (target == null) {
            return false;
        }
        // 运营管理员账号不可停用，避免把唯一的运营入口锁死
        if (SysUser.TYPE_OPS_ADMIN.equals(target.getAccountType())) {
            return false;
        }
        String status = enabled ? SysUser.STATUS_ENABLED : SysUser.STATUS_DISABLED;
        if (status.equals(target.getStatus())) {
            // 已是目标状态（重试）：保留请求审计但标明未变更，也不重复递增 pwd_version（Issue #293）
            audit(operator, enabled ? "启用账号" : "停用账号",
                    target.getUsername(), "已是「" + status + "」状态，未变更");
            return true;
        }
        boolean ok = sysUserMapper.updateStatus(accountId, status) > 0;
        if (ok) {
            audit(operator, enabled ? "启用账号" : "停用账号",
                    target.getUsername(), "状态变更为「" + status + "」");
        }
        return ok;
    }

    @Override
    @Transactional
    public boolean resetPassword(Integer accountId, String operator) {
        if (accountId == null) {
            return false;
        }
        SysUser target = sysUserMapper.findById(accountId);
        if (target == null) {
            return false;
        }
        // 入库的是默认口令的哈希（Issue #47），明文只在本机内存中短暂存在
        boolean ok = sysUserMapper.resetPassword(accountId,
                com.auv.dep.common.PasswordHasher.hash(DEFAULT_PASSWORD)) > 0;
        if (ok) {
            audit(operator, "重置密码", target.getUsername(), "已重置为默认密码并标记须改密");
        }
        return ok;
    }

    @Override
    public List<OpsAuditLog> auditLogs() {
        return auditLogMapper.findRecent(100);
    }

    @Override
    public Map<String, Object> monitor() {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("serverStatus", "运行中");
        data.put("checkTime", new SimpleDateFormat("yyyy-MM-dd HH:mm:ss").format(new java.util.Date()));
        // 数据库连通性自检：真实执行一次 SELECT 1，结果如实返回，不编造
        String dbStatus = "异常";
        try (Connection conn = dataSource.getConnection();
             Statement st = conn.createStatement()) {
            st.executeQuery("SELECT 1").close();
            dbStatus = "连通";
        } catch (Exception e) {
            dbStatus = "异常：" + e.getMessage();
        }
        data.put("dbStatus", dbStatus);
        data.put("vikaSyncEnabled", vikaProperties.isEnabled());
        // 执行记录单独降级：日志读取失败只标记不可用，不得吞掉已确认的应用/数据库诊断（Issue #345）
        List<Map<String, Object>> runs = new ArrayList<>();
        boolean jobRunsAvailable = true;
        try {
            for (JobRunLog r : jobRunLogMapper.findRecent(10)) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("jobName", r.getJobName());
                item.put("result", r.getResult());
                item.put("summary", r.getSummary());
                item.put("runTime", r.getCreateTime() == null ? null
                        : new SimpleDateFormat("yyyy-MM-dd HH:mm:ss").format(r.getCreateTime()));
                runs.add(item);
            }
        } catch (Exception e) {
            jobRunsAvailable = false;
            runs.clear();
        }
        data.put("jobRuns", runs);
        data.put("jobRunsAvailable", jobRunsAvailable);
        return data;
    }

    @Override
    public Map<String, Object> settings() {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("registrationOpen", isRegistrationOpen());
        return data;
    }

    @Override
    @Transactional
    public void setRegistrationOpen(boolean open, String operator) {
        sysConfigMapper.setValue(CONFIG_REGISTRATION_OPEN, open ? "true" : "false");
        audit(operator, "修改系统设置", "开放注册开关", open ? "已开启开放注册" : "已关闭开放注册");
    }

    @Override
    public boolean isRegistrationOpen() {
        String value = sysConfigMapper.getValue(CONFIG_REGISTRATION_OPEN);
        return value == null || "true".equalsIgnoreCase(value);
    }

    private void audit(String operator, String action, String target, String result) {
        OpsAuditLog log = new OpsAuditLog();
        log.setOperator(operator == null ? "unknown" : operator);
        log.setAction(action);
        log.setTarget(target);
        log.setResult(result);
        auditLogMapper.insert(log);
    }

    /** 运营展示统一北京时间（与实体 @JsonFormat GMT+8 同口径），不随 JVM 默认时区漂移 */
    private String formatTime(Date date) {
        if (date == null) {
            return null;
        }
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd HH:mm");
        fmt.setTimeZone(TimeZone.getTimeZone("GMT+8"));
        return fmt.format(date);
    }

    private Date laterOf(Date a, Date b) {
        if (a == null) {
            return b;
        }
        if (b == null) {
            return a;
        }
        return a.getTime() >= b.getTime() ? a : b;
    }
}
