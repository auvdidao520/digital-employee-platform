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
        if (user == null) {
            return null;
        }
        // 密码校验（Issue #47）：哈希行走 PBKDF2 校验；存量明文行比对成功后透明升级为哈希。
        // 严格格式判定（PR #76 CR）：以 pbkdf2$ 开头但格式不合法的存量值按明文处理，不锁死账号。
        String stored = user.getPassword();
        if (com.auv.dep.common.PasswordHasher.isHashed(stored)) {
            if (!com.auv.dep.common.PasswordHasher.verify(password, stored)) {
                return null;
            }
        } else {
            if (stored == null || !stored.equals(password)) {
                return null;
            }
            // 透明升级走 CAS（PR #76 CR）：WHERE 带旧值条件。若读到旧明文之后运营已重置密码，
            // 存储值已变、CAS 命中 0 行，此时重新读取并以最新存储值验证本次口令——
            // 验证通过才继续登录（例如重置恰好设为同一口令），否则拒绝，绝不覆盖新哈希。
            int rows = sysUserMapper.updatePasswordCas(user.getId(), stored,
                    com.auv.dep.common.PasswordHasher.hash(password));
            if (rows == 0) {
                SysUser fresh = sysUserMapper.findByUsername(user.getUsername());
                if (fresh == null
                        || !com.auv.dep.common.PasswordHasher.matches(password, fresh.getPassword())) {
                    return null;
                }
                user = fresh;
            }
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
    public String changePassword(Integer userId, String oldPassword, String newPassword) {
        if (userId == null || oldPassword == null) return "原密码不正确";
        if (newPassword == null || newPassword.length() < 6 || newPassword.length() > 256)
            return "新密码长度须为 6–256 位";
        if (newPassword.equals(oldPassword) || "123456".equals(newPassword))
            return "新密码不能与原密码或默认口令相同";
        SysUser brief = sysUserMapper.findById(userId);
        if (brief == null) return "账号不存在";
        SysUser full = sysUserMapper.findByUsername(brief.getUsername());
        if (full == null || !SysUser.STATUS_ENABLED.equals(full.getStatus())
                || !com.auv.dep.common.PasswordHasher.matches(oldPassword, full.getPassword()))
            return "原密码不正确或账号不可用";
        int version = full.getPwdVersion() == null ? 0 : full.getPwdVersion();
        int changed = sysUserMapper.changePasswordCas(userId, full.getPassword(), version,
                com.auv.dep.common.PasswordHasher.hash(newPassword));
        return changed == 1 ? null : "账号状态或密码已变化，请重新登录";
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
        // 新账号即新个人空间（Issue #64）：空间标识就是账号 id，业务数据按 space_id 隔离，
        // 新空间初始为空（员工/任务/知识库均无数据，评分规则首次读取时按默认生成）
        SysUser user = new SysUser();
        user.setUsername(name);
        user.setPassword(com.auv.dep.common.PasswordHasher.hash(password)); // 哈希入库（Issue #47）
        user.setRealName(realName == null || realName.trim().isEmpty() ? name : realName.trim());
        user.setRole("主管");
        user.setAccountType(SysUser.TYPE_OWNER);
        user.setStatus(SysUser.STATUS_ENABLED);
        user.setMustChangePwd(0);
        sysUserMapper.insert(user);
        return null;
    }
}
