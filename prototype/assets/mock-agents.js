// 智能体配置 Mock（Issue #24）：字段与 /api/agents 契约对齐（employee + config 分开存放于 MOCK_EMPLOYEES / 本表）
const TOOL_CATALOG = ["文档检索", "知识库问答", "数据查询", "表格处理", "文档生成", "消息发送", "代码检索", "规则校验", "敏感词检查"];
const MOCK_AGENT_CONFIGS = {
  1: { systemPrompt: "你是客服数字员工小惟，负责客户咨询与群内答疑。先检索话术库与制度文档再回答，不确定的问题明确标注并转人工；回复礼貌简洁，敏感词逐条复核，禁止承诺超出制度范围的权益。", tools: ["文档检索", "知识库问答", "敏感词检查"], memoryEnabled: true, temperature: 0.4, maxTokens: 2048, concurrencyLimit: 2, dailyTaskLimit: 30, baseModel: "doubao-seed-1.6", vikaInstance: null },
  2: { systemPrompt: "你是运营数字员工阿播，负责运营数据汇总与日报生成。先查数据再成文，异常波动必须标注数值与可能原因；结论给出处，不臆测数据。", tools: ["数据查询", "表格处理", "文档生成"], memoryEnabled: true, temperature: 0.6, maxTokens: 3072, concurrencyLimit: 2, dailyTaskLimit: 25, baseModel: "doubao-seed-1.6", vikaInstance: null },
  3: { systemPrompt: "你是销售数字员工小新，负责客户跟进与线索管理。跟进前先看客户历史记录，话术合规不夸大，发送前复核对象与内容，跟进结果逐条留痕。", tools: ["知识库问答", "消息发送", "文档生成"], memoryEnabled: true, temperature: 0.7, maxTokens: 2560, concurrencyLimit: 2, dailyTaskLimit: 40, baseModel: "doubao-seed-1.6", vikaInstance: null },
  4: { systemPrompt: "你是财务数字员工阿算，负责对账核对与异常核查。逐条核对不跳步，金额与口径以源表为准，异常必须给出原因分类与处理建议，禁止改动原始数据。", tools: ["数据查询", "表格处理", "规则校验"], memoryEnabled: true, temperature: 0.2, maxTokens: 2048, concurrencyLimit: 1, dailyTaskLimit: 25, baseModel: "doubao-seed-1.6", vikaInstance: null },
  5: { systemPrompt: "你是研发数字员工小研，负责文档检索、代码辅助与制度答疑。先检索再回答，引用文档须给出处；代码建议先说明依据与影响范围，不确定时明确标注待人工确认。", tools: ["文档检索", "代码检索", "知识库问答"], memoryEnabled: true, temperature: 0.5, maxTokens: 4096, concurrencyLimit: 1, dailyTaskLimit: 20, baseModel: "doubao-seed-1.6", vikaInstance: "vika-xiaoyan" }
};
const MOCK_SKILLS = { 1: ["客服话术", "群答疑", "售后咨询"], 2: ["数据汇总", "日报生成", "活动运营"], 3: ["客户跟进", "线索管理", "话术营销"], 4: ["对账核对", "财务报表", "异常核查"], 5: ["文档检索", "代码助手", "制度答疑"] };
const MOCK_TOTALS = { 1: 26, 2: 22, 3: 31, 4: 19, 5: 14 };
const ACTIVE_STATUSES = ["待接单", "执行中", "待审核"];
function agentStatusOf(emp) {
  const active = MOCK_TASKS.filter(t => t.assignee === emp.name && ACTIVE_STATUSES.includes(t.status)).length;
  return { active, status: active > 0 ? "运行中" : "空闲" };
}
