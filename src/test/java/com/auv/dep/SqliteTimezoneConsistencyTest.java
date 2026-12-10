package com.auv.dep;

import com.auv.dep.entity.SysUser;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.SysUserMapper;
import com.auv.dep.mapper.TaskMapper;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Issue #274 回归：SQLite 时间读写口径与 JVM 默认时区无关。
 *
 * CURRENT_TIMESTAMP 存 UTC 文本；驱动默认 getTimestamp 按 JVM 时区解析，
 * Asia/Shanghai 下新建工单创建时间会少 8 小时。修复后同一存储值在
 * UTC / Asia/Shanghai / America/Los_Angeles 下读出的时刻必须一致，
 * 且与真实当前时刻相差在数分钟内；序列化为北京时间的字符串也一致。
 */
public class SqliteTimezoneConsistencyTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static TimeZone originalTimeZone;

    @BeforeClass
    public static void startFresh() {
        originalTimeZone = TimeZone.getDefault();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        TimeZone.setDefault(originalTimeZone);
        if (ctx != null) {
            ctx.close();
        }
    }

    private static String beijing(Date date) {
        SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd HH:mm");
        fmt.setTimeZone(TimeZone.getTimeZone("GMT+8"));
        return fmt.format(date);
    }

    private Task insertTask(String title, Date deadline) {
        Task task = new Task();
        task.setSpaceId(1);
        task.setTitle(title);
        task.setContent("时区回归测试");
        task.setPriority("中");
        task.setStatus("待派发");
        task.setCreatorId(1);
        task.setDeadline(deadline);
        ctx.getBean(TaskMapper.class).insert(task);
        assertNotNull(task.getId());
        return task;
    }

    @Test
    public void newTaskCreateTimeIndependentOfJvmTimezone() {
        String[] zones = {"Asia/Shanghai", "UTC", "America/Los_Angeles"};
        for (String zone : zones) {
            TimeZone.setDefault(TimeZone.getTimeZone(zone));
            long before = System.currentTimeMillis();
            Task inserted = insertTask("时区回归-" + zone, null);
            Task read = ctx.getBean(TaskMapper.class).findById(inserted.getId());
            assertNotNull(read.getCreateTime());
            long deltaSeconds = Math.abs(read.getCreateTime().getTime() - before) / 1000;
            assertTrue(zone + " 下 createTime 与当前时刻相差 " + deltaSeconds + " 秒",
                    deltaSeconds < 180);

            // 同一存储值换 JVM 时区再读，时刻与北京时间序列化必须不变
            for (String other : zones) {
                TimeZone.setDefault(TimeZone.getTimeZone(other));
                Task reread = ctx.getBean(TaskMapper.class).findById(inserted.getId());
                assertEquals(zone + " 写入、" + other + " 读取的 createTime 时刻不一致",
                        read.getCreateTime(), reread.getCreateTime());
                assertEquals(beijing(read.getCreateTime()), beijing(reread.getCreateTime()));
            }
        }
    }

    @Test
    public void explicitDeadlineRoundTripsExactly() {
        Date deadline = new Date(1796905668000L);
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Shanghai"));
        Task inserted = insertTask("时区回归-deadline", deadline);
        for (String zone : new String[]{"UTC", "America/Los_Angeles", "Asia/Shanghai"}) {
            TimeZone.setDefault(TimeZone.getTimeZone(zone));
            Task read = ctx.getBean(TaskMapper.class).findById(inserted.getId());
            assertEquals(zone + " 下 deadline 时刻漂移", deadline, read.getDeadline());
        }
    }

    @Test
    public void seedTaskDisplaysAuthoredBeijingTime() {
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Shanghai"));
        Task seed = ctx.getBean(TaskMapper.class).findById(101);
        assertEquals("2026-11-30 09:12", beijing(seed.getCreateTime()));
        assertEquals("2026-12-02 18:00", beijing(seed.getDeadline()));
    }

    @Test
    public void lastLoginTimeUsesUtcConvention() {
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Shanghai"));
        SysUserMapper users = ctx.getBean(SysUserMapper.class);
        long before = System.currentTimeMillis();
        assertEquals(1, users.updateLastLogin(1));
        SysUser admin = users.findById(1);
        assertNotNull(admin.getLastLoginTime());
        long deltaSeconds = Math.abs(admin.getLastLoginTime().getTime() - before) / 1000;
        assertTrue("lastLoginTime 与当前时刻相差 " + deltaSeconds + " 秒", deltaSeconds < 180);
        assertTrue("刚登录的账号应计入今日活跃", users.countLoggedInToday() >= 1);
    }
}
