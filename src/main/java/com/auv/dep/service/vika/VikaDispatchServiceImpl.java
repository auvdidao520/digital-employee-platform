package com.auv.dep.service.vika;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.text.SimpleDateFormat;

/**
* 下发流程（与 OVSA 真实形态对齐，见 Issue #14 调研评论）：
* 健康检查 → 建会话（POST /bot/v1/sessions，session_id 存 task.vika_session_id）
* → 任务置「执行中」→ 同步 chat 下发任务全文（POST /bot/v1/chat，阻塞到执行结束）
* → 响应经 VikaSyncService 落库并把任务推到「待审核」。
* 本类不包数据库事务：HTTP 调用可能耗时较久，落库均为单条语句自动提交，
* 避免长占 SQLite 单连接。
*/
@Service
public class VikaDispatchServiceImpl implements VikaDispatchService {

private static final Logger log = LoggerFactory.getLogger(VikaDispatchServiceImpl.class);

@Autowired
private VikaProperties props;

@Autowired
private VikaClient vikaClient;

@Autowired
private VikaSyncService vikaSyncService;

@Autowired
private TaskMapper taskMapper;

@Autowired
private DigitalEmployeeMapper employeeMapper;

@Autowired
private TaskStepMapper taskStepMapper;

@Autowired
private AgentTaskContextMapper agentTaskContextMapper;

@Override
public void tryDispatch(Integer taskId) {
if (props.isEnabled()) tryDispatchAttempt(taskMapper.findById(taskId));
}

@Override
public void tryDispatchAttempt(Task task) {
if (!props.isEnabled() || task == null || task.getAssigneeId() == null
|| task.getNativeStage() != null
|| (!"待接单".equals(task.getStatus()) && !"执行中".equals(task.getStatus()))
|| (task.getVikaSessionId() != null && !task.getVikaSessionId().isEmpty())) {
return;
}
Integer taskId = task.getId();
DigitalEmployee employee = employeeMapper.findById(task.getAssigneeId());
if (employee == null || employee.getVikaInstance() == null
|| !task.getSpaceId().equals(employee.getSpaceId())
|| employee.getVikaInstance().trim().isEmpty()) {
return; // 未绑定 Vika：平台内模拟流转
}
String instance = employee.getVikaInstance().trim();
try {
if (!vikaClient.health()) {
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"Vika 下发失败：网关不可达（" + props.normalizedBaseUrl() + "），转平台内模拟流转");
return;
}
// Read the current assignment before remote work; if a transfer races,
// the conditional bind below rejects the obsolete attempt and no chat is sent.
String message = buildTaskMessage(task);
String sessionId = vikaClient.createSession(instance);
if (sessionId == null || sessionId.isEmpty()) throw new VikaException("Vika 未返回会话编号");
if (taskMapper.bindVikaAttempt(task, sessionId) != 1) return;
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"任务已下发至 Vika 实例「" + instance + "」（会话 " + sessionId + "）");
if ("待接单".equals(task.getStatus())) {
addStep(taskId, VikaSyncService.SOURCE_VIKA, employee.getName() + "（Vika）接单，开始执行");
}
// 同步 chat：阻塞到 Agent 执行结束，响应返回即完成信号
VikaChatResult result = vikaClient.chat(sessionId, instance, message);
vikaSyncService.ingestChatResult(taskId, result);
} catch (VikaException e) {
// 不中断派单：留痕后等待定时/手动同步回收（会话可能已建，记录可经会话详情补拉）
log.warn("Vika 下发任务 {} 失败：{}", taskId, e.getMessage());
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"Vika 执行调用失败：" + HttpVikaClient.abbreviate(e.getMessage(), 400)
+ "（可稍后经「同步 Vika 记录」回收）");
}
}

/** 组装下发给 Vika 的任务文本：智能体执行上下文快照（Issue #24，有则置前） + 标题 + 说明 + 技能/截止信息 + 产出要求 */
private String buildTaskMessage(Task task) {
StringBuilder sb = new StringBuilder();
AgentTaskContext ctx = agentTaskContextMapper.findByTaskId(task.getId());
if (ctx != null && ctx.getExecutionContext() != null && !ctx.getExecutionContext().isEmpty()) {
sb.append("【智能体执行上下文】\n").append(ctx.getExecutionContext()).append("\n【任务】\n");
}
sb.append("").append(task.getTitle());
if (task.getContent()!= null &&!task.getContent().isEmpty()) {
sb.append("\n").append(task.getContent());
}
if (task.getRequiredSkill()!= null &&!task.getRequiredSkill().isEmpty()) {
sb.append("\n").append(task.getRequiredSkill());
}
if (task.getDeadline()!= null) {
sb.append("\n").append(new SimpleDateFormat("yyyy-MM-dd HH:mm").format(task.getDeadline()));
}
sb.append("\n请执行该任务，完成后在回复中给出产出物摘要。");
return sb.toString();
}

private void addStep(Integer taskId, String source, String content) {
TaskStep step = new TaskStep();
Task owner = taskMapper.findById(taskId);
step.setSpaceId(owner == null ? null : owner.getSpaceId()); // 留痕归属随任务空间（Issue #64）
step.setTaskId(taskId);
step.setSource(source);
step.setContent(content.length() <= 470? content: content.substring(0, 470));
taskStepMapper.insert(step);
}
}
