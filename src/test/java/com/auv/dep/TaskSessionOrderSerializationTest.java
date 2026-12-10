package com.auv.dep;

import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.Test;

import java.time.Instant;
import java.util.Date;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Issue #423 回归：同一分钟内的留言与执行步骤，展示字符串同为分钟精度，
 * 但序列化必须带实际时刻的毫秒排序键，前端据此按发生顺序混排。
 * 存储口径为 UTC 时刻，展示为北京时间（GMT+8）。
 */
public class TaskSessionOrderSerializationTest {

    @Test
    public void sameMinuteEventsKeepMinuteDisplayAndExposeMillis() throws Exception {
        // 北京时间 2026-12-10 20:00:10 的留言、20:00:42 的步骤。
        TaskComment comment = new TaskComment();
        comment.setCreateTime(Date.from(Instant.parse("2026-12-10T12:00:10Z")));
        TaskStep step = new TaskStep();
        step.setStepTime(Date.from(Instant.parse("2026-12-10T12:00:42Z")));

        ObjectMapper mapper = new ObjectMapper();
        JsonNode commentJson = mapper.readTree(mapper.writeValueAsString(comment));
        JsonNode stepJson = mapper.readTree(mapper.writeValueAsString(step));

        assertEquals("展示仍为分钟精度", "2026-12-10 20:00", commentJson.path("createTime").asText());
        assertEquals("展示仍为分钟精度", "2026-12-10 20:00", stepJson.path("stepTime").asText());
        assertEquals(Instant.parse("2026-12-10T12:00:10Z").toEpochMilli(),
                commentJson.path("createTimeMillis").asLong());
        assertEquals(Instant.parse("2026-12-10T12:00:42Z").toEpochMilli(),
                stepJson.path("stepTimeMillis").asLong());
        assertTrue("早先留言的排序键应小于后来步骤",
                commentJson.path("createTimeMillis").asLong() < stepJson.path("stepTimeMillis").asLong());
    }

    @Test
    public void nullTimesExposeNullMillis() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        JsonNode commentJson = mapper.readTree(mapper.writeValueAsString(new TaskComment()));
        JsonNode stepJson = mapper.readTree(mapper.writeValueAsString(new TaskStep()));
        assertTrue(commentJson.path("createTimeMillis").isNull());
        assertTrue(stepJson.path("stepTimeMillis").isNull());
    }
}
