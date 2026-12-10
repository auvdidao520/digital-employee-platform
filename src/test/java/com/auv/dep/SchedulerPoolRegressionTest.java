package com.auv.dep;

import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

import java.util.Date;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Issue #434：普通定时派工（ScheduleTicker）、原生工单投递
 * （VikaNativeWorkOrderService.synchronize）与 Vika 定时回收
 * （VikaSyncServiceImpl.scheduledSync）三条 @Scheduled 路径共用默认
 * 单线程调度器时，一条同步等待 Vika 回复就会堵住另外两条，原生工单
 * 迟迟不能投递。调度器必须有足够线程让三条路径互不阻塞；同一方法
 * 的防重入仍由各自的 fixedDelay 保证（上一轮结束才排下一轮）。
 */
public class SchedulerPoolRegressionTest {

    @ClassRule
    public static TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void threeScheduledPathsCanRunConcurrently() throws Exception {
        ClassPathXmlApplicationContext ctx = SmokeTestContext.open(folder.newFolder());
        CountDownLatch release = new CountDownLatch(1);
        try {
            ThreadPoolTaskScheduler scheduler =
                    ctx.getBean("taskScheduler", ThreadPoolTaskScheduler.class);
            assertTrue("调度线程池至少容纳三条 @Scheduled 路径",
                    scheduler.getScheduledThreadPoolExecutor().getCorePoolSize() >= 3);

            CountDownLatch started = new CountDownLatch(3);
            CountDownLatch done = new CountDownLatch(3);
            Set<String> threads = ConcurrentHashMap.newKeySet();
            for (int i = 0; i < 3; i++) {
                scheduler.schedule(() -> {
                    threads.add(Thread.currentThread().getName());
                    started.countDown();
                    try {
                        // 模拟一条路径同步等待 Vika 长回复：三条必须能同时占住各自线程
                        release.await(10, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    } finally {
                        done.countDown();
                    }
                }, new Date());
            }
            assertTrue("三条定时路径应能同时运行，互不阻塞",
                    started.await(5, TimeUnit.SECONDS));
            assertEquals(3, threads.size());
            release.countDown();
            assertTrue(done.await(5, TimeUnit.SECONDS));
        } finally {
            release.countDown();
            ctx.close();
        }
    }
}
