package com.auv.dep;

import com.auv.dep.service.OpsService;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

import static org.junit.Assert.assertEquals;

/**
 * Issue #342 回归：运营总览近 7 日任务量统一按北京时间分桶。
 *
 * 修复前日期轴按 JVM 本地日期生成、SQL 却对 UTC 文本直接 date(create_time)
 * 分桶，北京时间 00:30 的工单（UTC 前一日 16:30）被记到前一天。
 * 本测试以北京时间今天为锚放边界工单，覆盖前一天 23:59、当天 00:00、
 * 当天 00:30、7 天左边界（含左界 00:00、排左界外前一分钟）、
 * 明天 00:00（窗口外）与无工单的 0 柱；create_time 的 UTC 文本与
 * epoch 毫秒整数两种存储形态都覆盖。同一断言在 JVM 默认时区
 * UTC / Asia/Shanghai 下各跑一遍，结果必须一致。
 */
public class OpsTrendBeijingDayTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter UTC_TEXT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private static ClassPathXmlApplicationContext ctx;
    private static TimeZone originalTimeZone;
    private static LocalDate today;

    @BeforeClass
    public static void startFresh() {
        originalTimeZone = TimeZone.getDefault();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        today = LocalDate.now(BEIJING);
        JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
        db.update("DELETE FROM task");
        // 当天 00:30（UTC 文本形态）：修复前记到前一天，本 Issue 的主角
        insert(db, "今天00:30", utcText(today.atTime(0, 30)));
        // 当天 00:00（epoch 毫秒整数形态）：零点整进当天
        insert(db, "今天00:00", epochMillis(today.atStartOfDay()));
        // 前一天 23:59（UTC 文本形态）：仍归前一天
        insert(db, "昨天23:59", utcText(today.minusDays(1).atTime(23, 59)));
        // 7 天左边界 00:00（UTC 文本形态）：窗口内，进最左柱
        insert(db, "左边界00:00", utcText(today.minusDays(6).atStartOfDay()));
        // 左边界外前一分钟（epoch 毫秒整数形态）：窗口外，不计数
        insert(db, "左边界外23:59", epochMillis(today.minusDays(7).atTime(23, 59)));
        // 明天 00:00（UTC 文本形态）：窗口右界外，不计数
        insert(db, "明天00:00", utcText(today.plusDays(1).atStartOfDay()));
    }

    @AfterClass
    public static void close() {
        TimeZone.setDefault(originalTimeZone);
        if (ctx != null) {
            ctx.close();
        }
    }

    private static String utcText(LocalDateTime beijingTime) {
        return beijingTime.atZone(BEIJING).withZoneSameInstant(ZoneOffset.UTC).format(UTC_TEXT);
    }

    private static long epochMillis(LocalDateTime beijingTime) {
        return beijingTime.atZone(BEIJING).toInstant().toEpochMilli();
    }

    private static void insert(JdbcTemplate db, String title, Object createTime) {
        db.update("INSERT INTO task (space_id, title, content, priority, status, creator_id, create_time) "
                + "VALUES (1, ?, '时区回归夹具', '中', '待派发', 1, ?)", title, createTime);
    }

    @Test
    @SuppressWarnings("unchecked")
    public void trendBucketsByBeijingDayRegardlessOfJvmTimezone() {
        // 左边界 1、中间四天 0 柱、昨天 1、今天 2（00:00 + 00:30）
        int[] expectedCounts = {1, 0, 0, 0, 0, 1, 2};
        for (String zone : new String[]{"UTC", "Asia/Shanghai"}) {
            TimeZone.setDefault(TimeZone.getTimeZone(zone));
            List<Map<String, Object>> trend = (List<Map<String, Object>>)
                    ctx.getBean(OpsService.class).overview().get("taskTrend");
            assertEquals(zone + " 下趋势应有 7 柱", 7, trend.size());
            for (int i = 0; i < 7; i++) {
                assertEquals(zone + " 下第 " + i + " 柱日期",
                        today.minusDays(6 - i).toString(), trend.get(i).get("date"));
                assertEquals(zone + " 下 " + trend.get(i).get("date") + " 任务量",
                        Integer.valueOf(expectedCounts[i]), trend.get(i).get("count"));
            }
        }
    }
}
