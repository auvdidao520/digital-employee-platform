package com.auv.dep;

import com.auv.dep.entity.Task;
import com.auv.dep.service.TaskService;
import com.auv.dep.service.vika.VikaChatResult;
import com.auv.dep.service.vika.VikaSyncService;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import javax.sql.DataSource;
import static org.junit.Assert.*;

public class VikaResultConsistencyTest {
    @Rule public TemporaryFolder data = TemporaryFolder.builder().assureDeletion().build();
    private ClassPathXmlApplicationContext ctx;
    private JdbcTemplate db;
    private VikaSyncService sync;
    private int taskId;

    @Before public void fixture() {
        ctx = SmokeTestContext.open(data.getRoot());
        db = new JdbcTemplate(ctx.getBean(DataSource.class));
        sync = ctx.getBean(VikaSyncService.class);
        Task task = new Task();
        task.setTitle("结果回写一致性回归");
        taskId = ctx.getBean(TaskService.class).create(task, 1).getId();
        db.update("UPDATE task SET status='执行中', assignee_id=1, vika_session_id=? WHERE id=?", "current-run",taskId);
    }

    @After public void close() {
        if (ctx != null) ctx.close();
    }

    private VikaChatResult reply(String session, String text) {
        VikaChatResult r = new VikaChatResult();
        r.setSessionId(session);
        r.setResponseId("response-1");
        r.setMessage(text);
        return r;
    }

    private int steps() {
        return db.queryForObject("SELECT count(*) FROM task_step WHERE task_id=?", Integer.class, taskId);
    }

    private int comments() {
        return db.queryForObject("SELECT count(*) FROM task_comment WHERE task_id=?", Integer.class, taskId);
    }

    private String status() {
        return db.queryForObject("SELECT status FROM task WHERE id=?", String.class, taskId);
    }

    @Test public void aFailedCommentRollsBackResultStepsAndAllowsAnIdempotentRetry() {
        int previous = steps();
        VikaChatResult reply = reply("current-run", "回归验证的完整结果");
        db.execute("CREATE TRIGGER refuse_test_comment BEFORE INSERT ON task_comment WHEN NEW.task_id = " +
                taskId + " BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END");
        try {
            assertThrows(RuntimeException.class, () -> sync.ingestChatResult(taskId, reply));
        } finally {
            db.execute("DROP TRIGGER refuse_test_comment");
        }
        assertEquals("no partial result steps",previous,steps());
        assertEquals(0,comments());
        assertEquals("执行中",status());

        sync.ingestChatResult(taskId,reply);
        sync.ingestChatResult(taskId,reply);
        assertEquals(previous+2,steps());
        assertEquals(1,comments());
        assertEquals("待审核",status());
    }

    @Test public void responseFromAnOldSessionDoesNotAffectTheCurrentTask() {
        int previous = steps();
        sync.ingestChatResult(taskId,reply("superseded-run","旧会话回复"));
        assertEquals("执行中",status());
        assertEquals(0,comments());
        assertEquals(previous,steps());
    }
}
