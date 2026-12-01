package com.auv.dep;

import com.auv.dep.common.PasswordHasher;
import com.auv.dep.entity.SysUser;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.service.OpsService;
import com.auv.dep.service.UserService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.util.Base64;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * 密码哈希 CR 回归（PR #76 维护者 CR，Review 6116688269）：
 * 1. 透明升级竞态：登录读旧明文后运营重置密码，CAS 必须命中 0 行、不得覆盖新哈希；
 *    最终只有重置后的密码可登录，旧密码不可。
 * 2. 无竞争时透明升级照常工作（CAS 成功路径）。
 * 3. 前缀边界：旧明文恰好以 pbkdf2$ 开头但格式不合法时按明文处理，不锁死、可登录可升级。
 * 4. verify 参数防护：超上限迭代数在派生前被拒；存量 100_000 次哈希继续可验。
 */
public class PasswordHashRaceSmokeTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;

    @BeforeClass
    public static void startFresh() {
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    private SysUserMapper users() {
        return ctx.getBean(SysUserMapper.class);
    }

    private UserService userService() {
        return ctx.getBean(UserService.class);
    }

    /** 直接插入一行明文密码账号（模拟存量旧库行） */
    private SysUser insertPlaintextUser(String username, String plaintext) {
        SysUser u = new SysUser();
        u.setUsername(username);
        u.setPassword(plaintext);
        u.setRealName(username);
        u.setRole("主管");
        u.setAccountType(SysUser.TYPE_OWNER);
        u.setStatus(SysUser.STATUS_ENABLED);
        u.setMustChangePwd(0);
        users().insert(u);
        return users().findByUsername(username);
    }

    @Test
    public void transparentUpgradeLosesCasToOpsReset() {
        SysUser u = insertPlaintextUser("raceuser", "old-pass-123");
        // 登录侧先读到旧明文（快照），随后运营重置密码（写入新哈希）
        String staleStored = users().findByUsername("raceuser").getPassword();
        assertEquals("old-pass-123", staleStored);
        assertTrue(ctx.getBean(OpsService.class).resetPassword(u.getId(), "opsadmin"));
        String afterReset = users().findByUsername("raceuser").getPassword();
        assertTrue(PasswordHasher.isHashed(afterReset));

        // 迟到的透明升级以旧值做 CAS：必须 0 行，且存储值不被覆盖
        int rows = users().updatePasswordCas(u.getId(), staleStored, PasswordHasher.hash("old-pass-123"));
        assertEquals("CAS 应命中 0 行", 0, rows);
        assertEquals("重置后的哈希不得被覆盖", afterReset, users().findByUsername("raceuser").getPassword());

        // 最终只有重置后的密码可登录，旧密码不可
        assertNull("旧密码应被拒", userService().login("raceuser", "old-pass-123"));
        assertNotNull("重置后的默认密码可登录", userService().login("raceuser", "123456"));
    }

    @Test
    public void transparentUpgradeStillWorksWithoutContention() {
        insertPlaintextUser("calmuser", "calm-pass-1");
        assertNotNull(userService().login("calmuser", "calm-pass-1"));
        String stored = users().findByUsername("calmuser").getPassword();
        assertTrue("登录后应已透明升级为合法哈希", PasswordHasher.isHashed(stored));
        assertNotNull("升级后仍可登录", userService().login("calmuser", "calm-pass-1"));
        assertNull(userService().login("calmuser", "wrong-pass"));
    }

    @Test
    public void prefixLikePlaintextIsNotLockedOut() {
        // 以 pbkdf2$ 开头但格式不合法：盐解码仅 3 字节、哈希过短 → 严格判定为非哈希
        String tricky = "pbkdf2$fake$AAAA$BBBB";
        assertFalse(PasswordHasher.isHashed(tricky));
        insertPlaintextUser("trickyuser", tricky);
        // 以该明文原样登录应成功（不锁死），并被透明升级为合法哈希
        assertNotNull("前缀型明文应可登录", userService().login("trickyuser", tricky));
        String stored = users().findByUsername("trickyuser").getPassword();
        assertTrue(PasswordHasher.isHashed(stored));
        assertFalse(stored.equals(tricky));
        assertNotNull("升级后仍可登录", userService().login("trickyuser", tricky));
        assertNull(userService().login("trickyuser", "pbkdf2$fake$AAAA$BBBC"));
    }

    @Test
    public void verifyRejectsAbusiveParametersBeforeDeriving() {
        Base64.Encoder enc = Base64.getEncoder();
        String salt = enc.encodeToString(new byte[16]);
        String hash = enc.encodeToString(new byte[32]);
        // 迭代数超上限（2_000_000）：解析阶段即拒绝，不做派生
        String abusive = "pbkdf2$999999999$" + salt + "$" + hash;
        assertFalse(PasswordHasher.isHashed(abusive));
        long start = System.nanoTime();
        assertFalse(PasswordHasher.verify("any", abusive));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;
        assertTrue("超限参数应在派生前被拒，实际耗时 " + elapsedMs + "ms", elapsedMs < 5000);
        // 盐过短（3 字节）同样不算合法哈希
        assertFalse(PasswordHasher.isHashed("pbkdf2$600000$AAAA$" + hash));
        // 段数不对不算合法哈希
        assertFalse(PasswordHasher.isHashed("pbkdf2$600000$" + salt));
    }

    @Test
    public void legacyIterationCountsRemainVerifiable() {
        // 存量 100_000 次哈希（种子口径）在新参数下继续可验，不被迫失效
        String legacy = PasswordHasher.hashWithSalt("legacy-pw", new byte[16], 100_000);
        assertTrue(PasswordHasher.isHashed(legacy));
        assertTrue(PasswordHasher.verify("legacy-pw", legacy));
        assertFalse(PasswordHasher.verify("other-pw", legacy));
        // 新哈希使用 600_000 次（OWASP 现行推荐口径）
        String fresh = PasswordHasher.hash("fresh-pw");
        assertTrue(fresh.startsWith("pbkdf2$600000$"));
        assertTrue(PasswordHasher.verify("fresh-pw", fresh));
    }
}
