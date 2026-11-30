package com.auv.dep;

import com.auv.dep.common.PasswordHasher;
import com.auv.dep.config.DatabaseInitializer;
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

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * 密码哈希冒烟（Issue #47）：真实 Spring + MyBatis + SQLite 链路验证——
 * 1. 种子账号入库即哈希（库中无明文），原口令 123456 可登录、错口令被拒；
 * 2. 新注册账号存哈希且可登录；
 * 3. 运营重置后存哈希、用默认口令可登录；
 * 4. 存量明文行经启动迁移（重跑 DatabaseInitializer）升级为哈希，原口令仍可登录；
 * 5. 登录路径的透明升级：明文行首次登录成功后即被改写为哈希。
 */
public class PasswordHashSmokeTest {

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

    @Test
    public void seedPasswordsAreHashedAndLoginWorks() {
        for (String name : new String[]{"admin", "viewer", "opsadmin"}) {
            SysUser u = users().findByUsername(name);
            assertNotNull(u);
            assertTrue(name + " 种子密码应为哈希", PasswordHasher.isHashed(u.getPassword()));
        }
        assertNotNull("admin 原口令可登录", userService().login("admin", "123456"));
        assertNull("错口令应被拒", userService().login("admin", "654321"));
    }

    @Test
    public void registerStoresHash() {
        assertNull(userService().register("hashuser", "s3cret-pw", "哈希用户"));
        SysUser u = users().findByUsername("hashuser");
        assertTrue(PasswordHasher.isHashed(u.getPassword()));
        assertTrue("库中不应出现明文口令", !u.getPassword().contains("s3cret-pw"));
        assertNotNull(userService().login("hashuser", "s3cret-pw"));
    }

    @Test
    public void opsResetStoresHash() {
        assertNull(userService().register("resetme", "old-pw-123", "待重置"));
        SysUser u = users().findByUsername("resetme");
        assertTrue(ctx.getBean(OpsService.class).resetPassword(u.getId(), "opsadmin"));
        SysUser after = users().findByUsername("resetme");
        assertTrue(PasswordHasher.isHashed(after.getPassword()));
        assertEquals(Integer.valueOf(1), after.getMustChangePwd());
        assertNotNull("重置后默认口令可登录", userService().login("resetme", "123456"));
        assertNull("旧口令应失效", userService().login("resetme", "old-pw-123"));
    }

    @Test
    public void legacyPlaintextUpgradedOnStartupMigration() throws Exception {
        assertNull(userService().register("legacy", "legacy-pw", "存量用户"));
        SysUser u = users().findByUsername("legacy");
        // 人工回滚成明文，模拟 #47 之前的存量库（以当前存储值作 CAS 期望值写入）
        users().updatePasswordCas(u.getId(), u.getPassword(), "legacy-pw");
        assertEquals("legacy-pw", users().findByUsername("legacy").getPassword());
        // 重跑启动初始化（幂等）：迁移应把明文行升级为哈希
        ctx.getBean(DatabaseInitializer.class).afterPropertiesSet();
        SysUser after = users().findByUsername("legacy");
        assertTrue(PasswordHasher.isHashed(after.getPassword()));
        assertNotNull("迁移后原口令仍可登录", userService().login("legacy", "legacy-pw"));
    }

    @Test
    public void legacyPlaintextUpgradedOnLogin() {
        assertNull(userService().register("legacy2", "legacy2-pw", "存量用户二"));
        SysUser u = users().findByUsername("legacy2");
        users().updatePasswordCas(u.getId(), u.getPassword(), "legacy2-pw");
        assertNotNull(userService().login("legacy2", "legacy2-pw"));
        assertTrue("登录成功后明文应被透明升级",
                PasswordHasher.isHashed(users().findByUsername("legacy2").getPassword()));
    }
}
