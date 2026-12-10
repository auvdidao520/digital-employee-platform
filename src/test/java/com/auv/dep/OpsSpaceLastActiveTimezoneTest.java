package com.auv.dep;

import com.auv.dep.service.OpsService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.util.Map;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

/**
 * Issue #341 回归：运营「空间管理」最近活跃取最后工单创建时间与空间主人
 * 最后登录时间的较晚者。两个时刻在库中都是 UTC 文本，比较必须按时刻
 * 进行、展示统一北京时间，与 JVM 默认时区无关。
 *
 * 旧实现把登录时间按 JVM 本地时区格式化后，与工单的 UTC 原始文本按
 * 字面比较：JVM 为 Asia/Shanghai 时，较新的工单会败给较早的登录。
 */
public class OpsSpaceLastActiveTimezoneTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static TimeZone originalTimeZone;

    // 五个空间，时刻均以 UTC 文本入库（北京时间 = UTC + 8 小时）：
    // 901 工单较晚：登录 12-10 01:00 北京 / 工单 12-10 03:00 北京
    // 902 登录较晚：登录 12-10 04:00 北京 / 工单 12-10 03:00 北京
    // 903 只有登录：登录 12-10 01:00 北京，无工单
    // 904 只有工单：工单 12-10 03:00 北京，从未登录
    // 905 两者皆无
    @BeforeClass
    public static void startFresh() throws Exception {
        originalTimeZone = TimeZone.getDefault();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        try (Connection conn = ctx.getBean(DataSource.class).getConnection()) {
            insertOwner(conn, 901, "2026-12-09 17:00:00");
            insertTask(conn, 901, "2026-12-09 19:00:00");
            insertOwner(conn, 902, "2026-12-09 20:00:00");
            insertTask(conn, 902, "2026-12-09 19:00:00");
            insertOwner(conn, 903, "2026-12-09 17:00:00");
            insertOwner(conn, 904, null);
            insertTask(conn, 904, "2026-12-09 19:00:00");
            insertOwner(conn, 905, null);
        }
    }

    @AfterClass
    public static void close() {
        TimeZone.setDefault(originalTimeZone);
        if (ctx != null) {
            ctx.close();
        }
    }

    private static void insertOwner(Connection conn, int id, String lastLoginUtc) throws Exception {
        try (PreparedStatement ps = conn.prepareStatement(
                "INSERT INTO sys_user (id, username, password, real_name, role, account_type, status, last_login_time)"
                        + " VALUES (?, ?, 'x', ?, '主管', 'OWNER', '启用', ?)")) {
            ps.setInt(1, id);
            ps.setString(2, "owner" + id);
            ps.setString(3, "空间主人" + id);
            ps.setString(4, lastLoginUtc);
            ps.executeUpdate();
        }
    }

    private static void insertTask(Connection conn, int spaceId, String createUtc) throws Exception {
        try (PreparedStatement ps = conn.prepareStatement(
                "INSERT INTO task (space_id, title, content, priority, status, creator_id, create_time)"
                        + " VALUES (?, '最近活跃回归工单', '时区回归', '中', '待派发', ?, ?)")) {
            ps.setInt(1, spaceId);
            ps.setInt(2, spaceId);
            ps.setString(3, createUtc);
            ps.executeUpdate();
        }
    }

    private Object lastActiveOf(int ownerId) {
        for (Map<String, Object> row : ctx.getBean(OpsService.class).spaces()) {
            if (Integer.valueOf(ownerId).equals(row.get("ownerId"))) {
                return row.get("lastActiveTime");
            }
        }
        throw new AssertionError("空间列表缺少 ownerId=" + ownerId);
    }

    @Test
    public void lastActiveComparesInstantsAndDisplaysBeijingTime() {
        for (String zone : new String[]{"Asia/Shanghai", "UTC"}) {
            TimeZone.setDefault(TimeZone.getTimeZone(zone));
            assertEquals(zone + " 下较晚工单应胜出", "2026-12-10 03:00", lastActiveOf(901));
            assertEquals(zone + " 下较晚登录应胜出", "2026-12-10 04:00", lastActiveOf(902));
            assertEquals(zone + " 下只有登录时取登录", "2026-12-10 01:00", lastActiveOf(903));
            assertEquals(zone + " 下只有工单时取工单", "2026-12-10 03:00", lastActiveOf(904));
            assertNull(zone + " 下两者皆无应为 null", lastActiveOf(905));
            assertNotNull(lastActiveOf(901));
        }
    }
}
