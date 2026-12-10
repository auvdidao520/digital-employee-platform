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

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;

/**
* 下发流程（与 OVSA 真实形态对齐，见 Issue #14 调研评论）：
* 健康检查 → 建会话（POST /bot/v1/sessions，session_id 存 task.vika_session_id）
* → 任务置「执行中」→ 同步 chat 下发任务全文（POST /bot/v1/chat，阻塞到执行结束）
* → 响应经 VikaSyncService 落库并把任务推到「待审核」。
* 建会话不等于接单（Issue #395）：chat 被网关明确拒绝（4xx 未入队）时退回
* 「待派发」释放员工并发名额；结果未知（超时/5xx 等）保持绑定等待同步回收。
* 本类不包数据库事务：HTTP 调用可能耗时较久，落库均为单条语句自动提交，
* 避免长占 SQLite 单连接。
*/
@Service
public class VikaDispatchServiceImpl implements VikaDispatchService {

private static final Logger log = LoggerFactory.getLogger(VikaDispatchServiceImpl.class);

/** 截止时间发送口径（Issue #420）：库内 UTC 存储，发给 Vika 统一北京时间并标注时区，
 * 与工单详情 @JsonFormat GMT+8 同口径，不随 JVM 默认时区漂移 */
private static final DateTimeFormatter DEADLINE_FORMAT =
DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.of("Asia/Shanghai"));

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
String boundSessionId = null;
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
boundSessionId = sessionId;
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"已为任务创建 Vika 会话（实例「" + instance + "」，会话 " + sessionId + "），正在下发执行请求");
// 同步 chat：阻塞到 Agent 执行结束，响应返回即完成信号。
// 建会话不等于接单（Issue #395）：接单留痕只能在 chat 成功返回后写，
// 明确拒绝/结果未知时不得先记已接单。
VikaChatResult result = vikaClient.chat(sessionId, instance, message);
if ("待接单".equals(task.getStatus())) {
addStep(taskId, VikaSyncService.SOURCE_VIKA, employee.getName() + "（Vika）接单，开始执行");
}
vikaSyncService.ingestChatResult(taskId, result);
} catch (VikaException e) {
log.warn("Vika 下发任务 {} 失败：{}", taskId, e.getMessage());
if (e.isDefinitiveRejection()) {
// 网关明确拒绝、请求未入队（Issue #395）：本轮未被接单，退回待派发释放
// 员工并发名额，可重新派单/指派；会话编号留痕备核对。条件更新失败说明
// 工单已被转交等并发操作改动，不误退，只留痕。
String expectedStatus = boundSessionId != null ? "执行中" : task.getStatus();
if (taskMapper.releaseVikaAttempt(task, boundSessionId, expectedStatus) == 1) {
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"Vika 明确拒绝执行请求（HTTP " + e.getHttpStatus() + "，未入队、未接单）："
+ HttpVikaClient.abbreviate(e.getMessage(), 300)
+ "；工单已退回「待派发」并释放员工并发名额"
+ (boundSessionId != null ? "（已解除会话 " + boundSessionId + " 绑定）" : "")
+ "，可重新派单或指派");
return;
}
}
if (boundSessionId != null) {
// 结果未知（超时/5xx/408/409 等）：可能已在执行，不解绑、不盲目重发，
// 保持执行中与会话绑定，等待定时/手动同步回收。
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"Vika 执行调用失败：" + HttpVikaClient.abbreviate(e.getMessage(), 400)
+ (e.isDefinitiveRejection()
? "（工单状态已变化，未退回待派发，保持会话绑定待核对）"
: "（结果未知，保持会话绑定，可稍后经「同步 Vika 记录」回收）"));
} else {
// 尚未绑定会话即失败：无可同步记录，如实留痕，工单保持原状态可转交/手动流转。
addStep(taskId, VikaSyncService.SOURCE_PLATFORM,
"Vika 下发失败：" + HttpVikaClient.abbreviate(e.getMessage(), 400)
+ "（未建会话、未接单）");
}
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
sb.append("\n截止时间：").append(DEADLINE_FORMAT.format(task.getDeadline().toInstant())).append("（北京时间）");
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
