package com.auv.dep.service.impl;

import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.AgentConfigMapper;
import com.auv.dep.mapper.AgentTaskContextMapper;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.AgentDefaults;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.EmployeeService;
import com.auv.dep.service.PerformanceService;
import com.auv.dep.vo.AgentConsoleVO;
import com.auv.dep.vo.AgentTestRunVO;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;

/**
* 智能体管理实现（Issue #24）。
*
* 配置生效链路：
* 1. 容量：Router 候选过滤与手动指派/转交前校验都走 prepareContext/isAvailable，
* 并发（进行中任务数）与每日上限（今日已分配数）任一触顶即拒绝并给出明确原因；
* 2. 快照：分配时把系统提示词、工具清单、生成参数与记忆上下文渲染成执行上下文原文，
* 落 agent_task_context 并写一条 task_step 留痕；配置事后修改不回改历史快照；
* 3. 执行：已绑定 Vika 的任务由 VikaDispatchService 把快照原文随任务下发；
* 平台内流转与控制台测试运行同样以快照/当前配置为据。
*/
@Service
public class AgentServiceImpl implements AgentService {

@Autowired
private DigitalEmployeeMapper employeeMapper;

@Autowired
private AgentConfigMapper configMapper;

@Autowired
private AgentTaskContextMapper contextMapper;

@Autowired
private TaskMapper taskMapper;

@Autowired
private TaskStepMapper taskStepMapper;

@Autowired
private EmployeeService employeeService;

@Autowired
private PerformanceService performanceService;

@Override
public List<AgentConsoleVO> listAgents(Integer spaceId) {
List<AgentConsoleVO> list = new ArrayList<>();
for (DigitalEmployee e: employeeService.list(spaceId)) {
AgentConsoleVO vo = new AgentConsoleVO();
vo.setEmployee(e);
vo.setConfig(configOf(spaceId, e.getId()));
list.add(vo);
}
return list;
}

@Override
public AgentConsoleVO console(Integer spaceId, Integer employeeId) {
DigitalEmployee employee = employeeService.get(spaceId, employeeId);
if (employee == null) {
return null;
}
AgentConsoleVO vo = new AgentConsoleVO();
vo.setEmployee(employee);
vo.setConfig(configOf(spaceId, employeeId));
vo.setTasks(taskMapper.findByEmployeeId(employeeId));
vo.setPerformance(performanceService.employeePerf(spaceId, employeeId));
return vo;
}

@Override
@Transactional
public AgentConfig configOf(Integer spaceId, Integer employeeId) {
DigitalEmployee employee = employeeMapper.findById(employeeId);
if (employee == null || !spaceId.equals(employee.getSpaceId())) {
return null; // 不存在与不属于本空间不区分（Issue #64）
}
AgentConfig config = configMapper.findByEmployeeId(employeeId);
if (config!= null) {
return config;
}
config = AgentDefaults.defaultFor(employee);
config.setSpaceId(employee.getSpaceId());
configMapper.insert(config);
return configMapper.findByEmployeeId(employeeId);
}

@Override
@Transactional
public AgentConfig saveConfig(Integer spaceId, Integer employeeId, AgentConfig config) {
DigitalEmployee employee = employeeMapper.findById(employeeId);
if (employee == null || !spaceId.equals(employee.getSpaceId())) {
throw new IllegalArgumentException("员工不存在：" + employeeId);
}
if (employee.archivedFlag()) {
throw new IllegalArgumentException("员工「" + employee.getName() + "」已归档，运行配置不可修改（历史配置保留只读）");
}
AgentConfig normalized = normalize(employee, config);
normalized.setSpaceId(employee.getSpaceId());
AgentConfig existing = configMapper.findByEmployeeId(employeeId);
if (existing == null) {
configMapper.insert(normalized);
} else {
configMapper.update(normalized);
}
return configMapper.findByEmployeeId(employeeId);
}

@Override
@Transactional
public boolean setEnabled(Integer spaceId, Integer employeeId, boolean enabled) {
DigitalEmployee employee = employeeMapper.findById(employeeId);
if (employee == null || !spaceId.equals(employee.getSpaceId())) {
return false;
}
if (employee.archivedFlag()) {
// 归档员工不可启用/停用：此前照常改 status 并回成功，但 isAvailable 仍判不可用，用户无从知晓（#286）
throw new TaskStateException("员工「" + employee.getName() + "」已归档，不能启用或停用");
}
DigitalEmployee update = new DigitalEmployee();
update.setId(employeeId);
update.setStatus(enabled? "空闲": "停用");
return employeeMapper.update(update) > 0;
}

@Override
public boolean isAvailable(DigitalEmployee employee, Integer excludeTaskId) {
if (employee == null || employee.archivedFlag() || "停用".equals(employee.getStatus())) {
return false;
}
AgentConfig config = configOf(employee.getSpaceId(), employee.getId());
int active = employeeMapper.countActiveTasksExcluding(employee.getId(), excludeTaskId);
if (active >= config.getConcurrencyLimit()) {
return false;
}
int today = contextMapper.countTodayAssignments(employee.getId());
return today < config.getDailyTaskLimit();
}

@Override
public AgentTaskContext prepareContext(Task task, DigitalEmployee employee, String dispatchMode) {
if (employee.archivedFlag()) {
throw new IllegalStateException("智能体「" + employee.getName() + "」已归档，不能接单");
}
if ("停用".equals(employee.getStatus())) {
throw new IllegalStateException("智能体「" + employee.getName() + "」已停用，不能接单");
}
AgentConfig config = configOf(employee.getSpaceId(), employee.getId());
int active = employeeMapper.countActiveTasksExcluding(employee.getId(), task.getId());
if (active >= config.getConcurrencyLimit()) {
throw new IllegalStateException("智能体「" + employee.getName() + "」已达并发上限（"
+ active + "/" + config.getConcurrencyLimit() + "），不能再接新任务");
}
int today = contextMapper.countTodayAssignments(employee.getId());
if (today >= config.getDailyTaskLimit()) {
throw new IllegalStateException("智能体「" + employee.getName() + "」已达每日任务上限（"
+ today + "/" + config.getDailyTaskLimit() + "），不能再接新任务");
}

boolean memory = Boolean.TRUE.equals(config.getMemoryEnabled());
String history = memory? buildHistoryContext(employee)
: "长期记忆关闭：不带入历史绩效与历史任务上下文。";

AgentTaskContext ctx = new AgentTaskContext();
ctx.setSpaceId(task.getSpaceId());
ctx.setTaskId(task.getId());
ctx.setEmployeeId(employee.getId());
ctx.setSystemPrompt(config.getSystemPrompt());
ctx.setTools(config.getTools());
ctx.setMemoryEnabled(memory);
ctx.setTemperature(config.getTemperature());
ctx.setMaxTokens(config.getMaxTokens());
ctx.setConcurrencyLimit(config.getConcurrencyLimit());
ctx.setDailyTaskLimit(config.getDailyTaskLimit());
ctx.setDispatchMode(dispatchMode);
ctx.setHistoryContext(history);
ctx.setExecutionContext(renderExecutionContext(employee, config, history));
return ctx;
}

@Override
@Transactional
public AgentTaskContext saveContext(AgentTaskContext context) {
contextMapper.deleteByTaskId(context.getTaskId());
contextMapper.insert(context);
TaskStep step = new TaskStep();
step.setSpaceId(context.getSpaceId());
step.setTaskId(context.getTaskId());
step.setSource("平台");
step.setContent(stepSummary(context));
taskStepMapper.insert(step);
return contextMapper.findByTaskId(context.getTaskId());
}

@Override
@Transactional
public AgentTaskContext assignAtomically(Task task, DigitalEmployee employee) {
AgentTaskContext ctx = prepareContext(task, employee, "手动指派");
if (taskMapper.claimPendingAssignment(task.getSpaceId(), task.getId(), employee.getId()) != 1) {
throw new TaskStateException("该工单不再处于「待派发」状态，未重复指派");
}
return saveContext(ctx);
}

@Override
public AgentTaskContext contextOfTask(Integer taskId) {
return contextMapper.findByTaskId(taskId);
}

@Override
public AgentTestRunVO testRun(Integer spaceId, Integer employeeId, String input) {
DigitalEmployee employee = employeeMapper.findById(employeeId);
if (employee == null || !spaceId.equals(employee.getSpaceId())) {
throw new IllegalArgumentException("员工不存在：" + employeeId);
}
if (employee.archivedFlag()) {
throw new IllegalArgumentException("员工「" + employee.getName() + "」已归档，不能测试运行");
}
if (input == null || input.trim().isEmpty()) {
throw new IllegalArgumentException("测试输入不能为空");
}
AgentConfig config = configOf(spaceId, employeeId);
boolean memory = Boolean.TRUE.equals(config.getMemoryEnabled());
String history = memory? buildHistoryContext(employee)
: "长期记忆关闭：不带入历史绩效与历史任务上下文。";
List<String> tools = splitTools(config.getTools());

AgentTestRunVO vo = new AgentTestRunVO();
vo.setSimulated(true);
vo.setNotice("平台内模拟执行：未调用真实模型、未下发 Vika、未产生真实任务，仅按当前配置演示执行上下文的组装与约束。");
vo.setInput(input.trim());
vo.setConfig(config);
vo.setHistoryContext(history);
vo.setTools(tools);
vo.setOutput(buildSimulatedOutput(employee, config, tools, history, input.trim()));
return vo;
}

/** 长期记忆上下文：历史绩效（平均分/累计完成）+ 近期已完成任务摘要 */
private String buildHistoryContext(DigitalEmployee employee) {
StringBuilder sb = new StringBuilder();
sb.append("历史绩效平均分 ").append(employee.getAvgScore() == null? 0: employee.getAvgScore())
.append("，累计完成 ").append(employee.getTotalTasks() == null? 0: employee.getTotalTasks()).append(" 项任务。");
List<Task> recent = taskMapper.findRecentCompletedByEmployeeId(employee.getId(), 3);
if (recent == null || recent.isEmpty()) {
sb.append("近期暂无已完成任务记录。");
} else {
sb.append("近期完成：");
for (int i = 0; i < recent.size(); i++) {
if (i > 0) {
sb.append("；");
}
Task t = recent.get(i);
sb.append(t.getTitle());
if (t.getScore()!= null) {
sb.append("（").append(t.getScore()).append(" 分）");
}
}
sb.append("。");
}
return sb.toString();
}

/** 执行上下文原文：系统提示词 + 工具约束 + 生成参数 + 记忆上下文（下发 Vika 时随任务发送） */
private String renderExecutionContext(DigitalEmployee employee, AgentConfig config, String history) {
return "系统提示词：" + config.getSystemPrompt() + "\n"
+ "启用工具（仅可使用以下工具）：" + config.getTools() + "\n"
+ "生成参数：temperature=" + config.getTemperature() + "，maxTokens=" + config.getMaxTokens() + "\n"
+ "历史上下文：" + history;
}

/** task_step 留痕摘要（列宽 500，控制在 470 以内） */
private String stepSummary(AgentTaskContext ctx) {
DigitalEmployee employee = employeeMapper.findById(ctx.getEmployeeId());
String name = employee == null? ("#" + ctx.getEmployeeId()): employee.getName();
String prompt = ctx.getSystemPrompt() == null? "": ctx.getSystemPrompt();
String summary = "智能体配置快照（" + ctx.getDispatchMode() + "）：" + name + " 按配置执行——"
+ "系统提示词 " + prompt.length() + " 字；工具：" + ctx.getTools() + "；"
+ "长期记忆：" + (Boolean.TRUE.equals(ctx.getMemoryEnabled())
? "开启（带入历史绩效与近期任务摘要）": "关闭（不带历史上下文）") + "；"
+ "temperature=" + ctx.getTemperature() + "，maxTokens=" + ctx.getMaxTokens() + "；"
+ "并发上限 " + ctx.getConcurrencyLimit() + "，每日上限 " + ctx.getDailyTaskLimit() + "。";
return summary.length() <= 470? summary: summary.substring(0, 470);
}

/** 模拟产出：按配置规则化生成，明确区分于真实模型回复 */
private String buildSimulatedOutput(DigitalEmployee employee, AgentConfig config,
List<String> tools, String history, String input) {
StringBuilder sb = new StringBuilder();
sb.append("【模拟产出 · 非真实模型回复】\n");
sb.append(employee.getName()).append("（").append(employee.getRoleType()).append("）已按系统提示词受理测试输入：")
.append(input).append("\n");
sb.append("执行计划（按启用工具约束）：");
if (tools.isEmpty()) {
sb.append("无可用工具，仅凭提示词直接作答。");
} else {
for (int i = 0; i < tools.size(); i++) {
sb.append(i == 0? "": " → ").append(tools.get(i));
}
sb.append("。");
}
sb.append("\n记忆上下文：").append(history);
sb.append("\n生成参数：temperature=").append(config.getTemperature())
.append("，maxTokens=").append(config.getMaxTokens()).append("。");
return sb.toString();
}

/** 配置校验与归一化：范围兜底、工具只认目录内名称、空值回落岗位默认 */
private AgentConfig normalize(DigitalEmployee employee, AgentConfig input) {
AgentConfig defaults = AgentDefaults.defaultFor(employee);
AgentConfig c = new AgentConfig();
c.setEmployeeId(employee.getId());
String prompt = input == null? null: input.getSystemPrompt();
c.setSystemPrompt(prompt == null || prompt.trim().isEmpty()
? defaults.getSystemPrompt(): prompt.trim());
if (c.getSystemPrompt().length() > 2000) {
throw new IllegalArgumentException("系统提示词不能超过 2000 字");
}
c.setTools(normalizeTools(input == null? null: input.getTools(), defaults.getTools()));
c.setMemoryEnabled(input!= null && input.getMemoryEnabled()!= null
? input.getMemoryEnabled(): defaults.getMemoryEnabled());
c.setTemperature(checkRange(input == null? null: input.getTemperature(),
defaults.getTemperature(), 0.0, 2.0, "temperature"));
c.setMaxTokens(checkRange(input == null? null: input.getMaxTokens(),
defaults.getMaxTokens(), 128, 32768, "maxTokens"));
c.setConcurrencyLimit(checkRange(input == null? null: input.getConcurrencyLimit(),
defaults.getConcurrencyLimit(), 1, 20, "并发上限"));
c.setDailyTaskLimit(checkRange(input == null? null: input.getDailyTaskLimit(),
defaults.getDailyTaskLimit(), 1, 500, "每日任务上限"));
return c;
}

private String normalizeTools(String tools, String fallback) {
// null = 未提供该字段，回落岗位默认；显式提供（含空串 = 取消全部工具）按目录过滤后原样保存，可为空（#285）
if (tools == null) {
return fallback;
}
LinkedHashSet<String> picked = new LinkedHashSet<>();
for (String t: tools.split(",")) {
String name = t.trim();
if (AgentDefaults.TOOL_CATALOG.contains(name)) {
picked.add(name);
}
}
return String.join(",", picked);
}

private Double checkRange(Double v, Double def, double min, double max, String label) {
double value = v == null? def: v;
if (value < min || value > max) {
throw new IllegalArgumentException(label + " 必须在 " + min + "–" + max + " 之间");
}
return value;
}

private Integer checkRange(Integer v, Integer def, int min, int max, String label) {
int value = v == null? def: v;
if (value < min || value > max) {
throw new IllegalArgumentException(label + " 必须在 " + min + "–" + max + " 之间");
}
return value;
}

private List<String> splitTools(String tools) {
if (tools == null || tools.trim().isEmpty()) {
return new ArrayList<>();
}
return Arrays.asList(tools.split(","));
}
}
