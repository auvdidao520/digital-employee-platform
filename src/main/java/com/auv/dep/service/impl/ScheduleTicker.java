package com.auv.dep.service.impl;

import com.auv.dep.service.ScheduleService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 定时任务调度器（总纲 #32 PR-B）：每分钟检查到期并触发生成任务。
 * 独立成组件，避免 @Scheduled 方法落在事务 JDK 代理之后无法调用
 * （与 VikaSyncServiceImpl 的定时回收同一调度基础设施）。
 */
@Component
public class ScheduleTicker {

    private static final Logger log = LoggerFactory.getLogger(ScheduleTicker.class);

    @Autowired
    private ScheduleService scheduleService;

    @Scheduled(fixedDelay = 60000, initialDelay = 45000)
    public void tick() {
        try {
            int n = scheduleService.runDue();
            if (n > 0) {
                log.info("定时任务调度：本轮触发 {} 条", n);
            }
        } catch (Exception e) {
            log.warn("定时任务调度异常：{}", e.getMessage());
        }
    }
}
