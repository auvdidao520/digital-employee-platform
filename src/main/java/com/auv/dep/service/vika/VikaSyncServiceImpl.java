package com.auv.dep.service.vika;

import com.auv.dep.entity.JobRunLog;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskComment;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.JobRunLogMapper;
import com.auv.dep.mapper.TaskCommentMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Collections;
import java.util.List;

@Service
public class VikaSyncServiceImpl implements VikaSyncService {

    private static final Logger log = LoggerFactory.getLogger(VikaSyncServiceImpl.class);
    /** task_step.content 列宽 500，留余量 */
    private static final int STEP_MAX = 470;

    @Autowired
    private VikaProperties props;

    @Autowired
    private VikaClient vikaClient;

    @Autowired
    private TaskMapper taskMapper;

    @Autowired
    private TaskStepMapper taskStepMapper;

    @Autowired
    private TaskCommentMapper taskCommentMapper;

    @Autowired
    private JobRunLogMapper jobRunLogMapper;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Override
    public void ingestChatResult(Integer taskId, VikaChatResult result) {
        Task task = taskMapper.findById(taskId);
        if (task == null || !inProgress(task) || task.getVikaSessionId() == null
                || !task.getVikaSessionId().equals(result.getSessionId())) return;
        String reply = result.getMessage();
        if (reply == null || reply.trim().isEmpty()) return;
        recordResult(task, reply, result.getEvents(), false);
    }

    private enum SyncState { RECLAIMED, WAITING, FAILED }

    private static final class SyncResult {
        final SyncState state;
        final String message;

        SyncResult(SyncState state, String message) {
            this.state = state;
            this.message = message;
        }
    }

    @Override
    public String syncTask(Integer taskId) {
        return sync(taskId).message;
    }

    private SyncResult sync(Integer taskId) {
        if (!props.isEnabled()) {
            return new SyncResult(SyncState.WAITING, "Vika 接入未启用（vika.enabled=false）");
        }
        Task task = taskMapper.findById(taskId);
        if (task == null) {
            return new SyncResult(SyncState.WAITING, "任务不存在：" + taskId);
        }
        if (task.getVikaSessionId() == null || task.getVikaSessionId().isEmpty()) {
            return new SyncResult(SyncState.WAITING, "该任务未下发到 Vika，无可同步记录");
        }
        if (!inProgress(task)) {
            return new SyncResult(SyncState.WAITING, "任务当前状态「" + task.getStatus() + "」，不在执行阶段，无需同步");
        }
        VikaSessionDetail detail;
        try {
            detail = vikaClient.getSession(task.getVikaSessionId());
        } catch (VikaException e) {
            return new SyncResult(SyncState.FAILED, "同步失败：" + e.getMessage());
        }
        if (!task.getVikaSessionId().equals(detail.getSessionId())) {
            return new SyncResult(SyncState.FAILED, "未回收：会话返回的标识不符");
        }
        // 会话详情只有消息级记录（无事件细节），粒度如实止于此
        String reply = detail.lastAssistantContent();
        if (reply == null || reply.trim().isEmpty()) {
            return new SyncResult(SyncState.WAITING, "Vika 侧暂无执行回复（会话进行中），稍后再试");
        }
        try {
            return recordResult(task, reply, Collections.emptyList(), true)
                    ? new SyncResult(SyncState.RECLAIMED, "同步成功：已回收 Vika 执行记录，任务转入待审核")
                    : new SyncResult(SyncState.WAITING, "无需同步：任务已完成回收或执行状态已变");
        } catch (RuntimeException error) {
            log.warn("Vika 同步未保存任务 {}", taskId, error);
            return new SyncResult(SyncState.FAILED, "同步失败：本次结果未保存，可稍后重试");
        }
    }

    /** 定时回收：扫描已下发 Vika 但未落库的任务逐个对账（间隔见 vika.sync-interval-seconds） */
    @Scheduled(fixedDelayString = "${vika.sync-interval-seconds}000",
               initialDelayString = "${vika.sync-interval-seconds}000")
    public void scheduledSync() {
        if (!props.isEnabled()) {
            return;
        }
        List<Task> pending = taskMapper.findVikaPending();
        int reclaimed = 0;
        int waiting = 0;
        int failed = 0;
        for (Task task : pending) {
            try {
                SyncResult result = sync(task.getId());
                log.info("Vika 定时同步任务 {}：{}", task.getId(), result.message);
                switch (result.state) {
                    case RECLAIMED: reclaimed++; break;
                    case WAITING: waiting++; break;
                    case FAILED: failed++; break;
                }
            } catch (Exception e) {
                log.warn("Vika 定时同步任务 {} 异常：{}", task.getId(), e.getMessage());
                failed++;
            }
        }
        // 执行结果落 job_run_log，供运营后台运行监控读取（Issue #30）；未启用时不产生记录
        try {
            JobRunLog run = new JobRunLog();
            run.setJobName("Vika 会话定时同步");
            run.setResult(failed == 0 ? "成功" : failed == pending.size() ? "失败" : "部分失败");
            run.setSummary("扫描待同步任务 " + pending.size() + " 条，已回收 " + reclaimed
                    + " 条，暂未回收 " + waiting + " 条，失败 " + failed + " 条");
            jobRunLogMapper.insert(run);
        } catch (Exception e) {
            log.warn("定时任务执行记录写入失败：{}", e.getMessage());
        }
    }

    private boolean recordResult(Task expected, String reply, List<JsonNode> events, boolean fromSync) {
        // No remote I/O inside this transaction. The conditional update claims one completion;
        // if any of its related rows fail, the state transition and previous rows roll back.
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        return Boolean.TRUE.equals(tx.execute(status -> {
            if (taskMapper.finishVikaResult(expected, HttpVikaClient.abbreviate(reply, 480)) != 1) {
                return false;
            }
            if (events != null) {
                for (JsonNode event : events) {
                    String type = event.path("type").asText("");
                    String data = HttpVikaClient.abbreviate(dataText(event), 440);
                    switch (type) {
                        case "tool_call":
                            addStep(expected, "Vika 工具调用：" + data);
                            break;
                        case "tool_result":
                            addStep(expected, "Vika 工具结果：" + data);
                            break;
                        case "iteration":
                            addStep(expected, "Vika 执行轮次：" + data);
                            break;
                        default:
                            break;
                    }
                }
            }
            addStep(expected, (fromSync ? "Vika 回复（同步回收）：" : "Vika 执行完成：")
                    + HttpVikaClient.abbreviate(reply, 430));
            addComment(expected.getId(), expected, reply);
            addStep(expected, "Vika 执行完成，任务转入待审核，等待主管验收结算");
            return true;
        }));
    }

    /** Vika 的最终回复同时以员工名义留一条协作留言（task_comment.content 列宽 1000，截断留余量） */
    private void addComment(Integer taskId, Task task, String reply) {
        String author = task.getAssigneeName() == null ? "Vika" : task.getAssigneeName();
        TaskComment comment = new TaskComment();
        comment.setSpaceId(task.getSpaceId()); // 留痕归属随任务空间（Issue #64）
        comment.setTaskId(taskId);
        comment.setAuthorName(author);
        comment.setContent(HttpVikaClient.abbreviate(reply, 950));
        taskCommentMapper.insert(comment);
    }

    private boolean inProgress(Task task) {
        return "待接单".equals(task.getStatus()) || "执行中".equals(task.getStatus());
    }

    private void addStep(Task task, String content) {
        TaskStep step = new TaskStep();
        step.setSpaceId(task.getSpaceId());
        step.setTaskId(task.getId());
        step.setSource(SOURCE_VIKA);
        step.setContent(content.length() <= STEP_MAX ? content : content.substring(0, STEP_MAX));
        taskStepMapper.insert(step);
    }

    /** 事件 data 可能是字符串或 JSON 对象，统一转文本 */
    private String dataText(JsonNode event) {
        JsonNode data = event.path("data");
        if (data.isMissingNode() || data.isNull()) {
            return "";
        }
        return data.isTextual() ? data.asText() : data.toString();
    }
}
