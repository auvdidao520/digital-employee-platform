package com.auv.dep;

import com.auv.dep.common.ApiResult;
import com.auv.dep.controller.ScheduleController;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.SysUser;
import com.auv.dep.service.ScheduleService;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.Month;
import java.time.ZoneId;
import java.util.Collections;
import static org.junit.Assert.*;

public class ScheduleCalendarSmokeTest {
    private static final String IMPOSSIBLE = "0 0 0 31 6 *";
    @Rule public final TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();

    @Test public void cannotEnableScheduleWithNoNextOccurrence() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            ScheduleService schedules = ctx.getBean(ScheduleService.class);
            int before = schedules.list(1).size();
            IllegalArgumentException error = assertThrows(IllegalArgumentException.class,
                    () -> schedules.create(1, draft("不可能的日期", IMPOSSIBLE, 1)));
            assertTrue(error.getMessage().contains("下次执行"));
            assertEquals(before, schedules.list(1).size());

            ScheduledTask existing = schedules.create(1, draft("可运行计划", "0 0 9 * * *", 1));
            ScheduledTask invalidEdit = draft("错误编辑", IMPOSSIBLE, 1);
            invalidEdit.setId(existing.getId());
            assertThrows(IllegalArgumentException.class, () -> schedules.update(1, invalidEdit));
            assertEquals(existing.getCronExpr(), schedules.get(1, existing.getId()).getCronExpr());
        }
    }

    @Test public void enablingOldImpossiblePlanKeepsItPausedAndCanBeRepaired() {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            ScheduleService schedules = ctx.getBean(ScheduleService.class);
            ScheduledTask plan = schedules.create(1, draft("旧暂停计划", IMPOSSIBLE, 0));
            assertNull(plan.getNextRunAt());
            ScheduleController controller = new ScheduleController();
            ReflectionTestUtils.setField(controller, "scheduleService", schedules);
            MockHttpSession session = new MockHttpSession();
            SysUser user = new SysUser();
            user.setId(1);
            session.setAttribute("loginUser", user);
            ApiResult response = controller.toggle(plan.getId(), Collections.singletonMap("enabled", true), session);
            assertEquals(1, response.getCode());
            assertTrue(response.getMsg().contains("下次执行"));
            assertEquals(Integer.valueOf(0), schedules.get(1, plan.getId()).getEnabled());

            plan.setCronExpr("0 0 9 29 2 *");
            assertEquals(Integer.valueOf(0), schedules.update(1, plan).getEnabled());
            ScheduledTask leap = schedules.toggle(1, plan.getId(), true);
            // cron 墙钟时间固定按北京时间解释（Issue #378）：occurrence 须按
            // Asia/Shanghai 解读，不得按 JVM 默认时区（UTC 部署下旧实现会偏 8 小时）。
            java.time.ZonedDateTime occurrence = leap.getNextRunAt().toInstant()
                    .atZone(ZoneId.of("Asia/Shanghai"));
            assertEquals(Month.FEBRUARY, occurrence.getMonth());
            assertEquals(29, occurrence.getDayOfMonth());
            assertEquals(9, occurrence.getHour());
            assertEquals(0, occurrence.getMinute());
            assertNotNull(schedules.create(1, draft("每日计划", "0 0 9 * * *", 1)).getNextRunAt());
        }
    }

    private ScheduledTask draft(String name, String cron, int enabled) {
        ScheduledTask plan = new ScheduledTask();
        plan.setName(name);
        plan.setTaskTitle(name);
        plan.setPreset("CUSTOM");
        plan.setCronExpr(cron);
        plan.setEnabled(enabled);
        return plan;
    }
}
