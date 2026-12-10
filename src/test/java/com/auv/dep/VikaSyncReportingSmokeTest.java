package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaClient;
import com.auv.dep.service.vika.VikaException;
import com.auv.dep.service.vika.VikaProperties;
import com.auv.dep.service.vika.VikaSessionDetail;
import com.auv.dep.service.vika.VikaSyncServiceImpl;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import java.lang.reflect.Field;
import java.util.Map;
import javax.sql.DataSource;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class VikaSyncReportingSmokeTest {
    @Rule public final TemporaryFolder database = TemporaryFolder.builder().assureDeletion().build();

    @Test
    public void schedulerDoesNotCountFailedAndWaitingSessionsAsReclaimed() throws Exception {
        try (ClassPathXmlApplicationContext ctx = SmokeTestContext.open(database.getRoot())) {
            JdbcTemplate db = new JdbcTemplate(ctx.getBean(DataSource.class));
            // Two isolated rows: one upstream failure, and one not finished yet.
            TaskService tasks = ctx.getBean(TaskService.class);
            addPending(tasks, db, "no-connection");
            addPending(tasks, db, "no-reply-yet");
            VikaSyncServiceImpl sync = ctx.getBean(VikaSyncServiceImpl.class);
            set(sync, "vikaClient", new VikaClient() {
                @Override public boolean health() { throw new AssertionError(); }
                @Override public String createSession(String userId) { throw new AssertionError(); }
                @Override public VikaChatResult chat(String s, String u, String m) { throw new AssertionError(); }
                @Override public VikaSessionDetail getSession(String id) {
                    if ("no-connection".equals(id)) throw new VikaException("回归用网关故障");
                    VikaSessionDetail detail = new VikaSessionDetail();
                    detail.setSessionId(id);
                    return detail;
                }
            });
            set(ctx.getBean(VikaProperties.class), "enabled", true);
            sync.scheduledSync();

            Map<String, Object> run = db.queryForMap("SELECT result, summary FROM job_run_log WHERE job_name=? "
                    + "ORDER BY id DESC LIMIT 1", "Vika 会话定时同步");
            assertEquals("部分失败", run.get("result"));
            String summary = run.get("summary").toString();
            assertTrue(summary, summary.contains("已回收 0"));
            assertTrue(summary, summary.contains("暂未回收 1"));
            assertTrue(summary, summary.contains("失败 1"));
        }
    }

    private static void addPending(TaskService tasks, JdbcTemplate db, String session) {
        Task draft = new Task();
        draft.setTitle("回流记录验证");
        int id = tasks.create(draft, 1).getId();
        db.update("UPDATE task SET status='执行中', assignee_id=1, vika_session_id=? WHERE id=?", session, id);
    }

    private static void set(Object target, String key, Object value) throws Exception {
        Field f = target.getClass().getDeclaredField(key);
        f.setAccessible(true);
        f.set(target, value);
    }
}
