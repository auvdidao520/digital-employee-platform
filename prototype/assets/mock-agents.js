// 智能体配置 Mock（Issue #24）：字段与 /api/agents 契约对齐（预设场景：软件开发 coding，总纲 #32）
const TOOL_CATALOG = ["代码检索", "代码生成", "静态分析", "单元测试运行", "规则校验", "文档检索", "文档生成", "知识库问答", "消息发送"];
const MOCK_AGENT_CONFIGS = {
  1: { systemPrompt: "你是代码审查数字员工小惟，负责代码审查与质量把关。按 P0-P3 分级提问题，每条给文件与行号、原因与修改建议；重点看并发、幂等与异常处理，不放过空指针与资源泄漏；只提有把握的问题，不确定的标注待确认。", tools: ["代码检索", "静态分析", "规则校验"], memoryEnabled: true, temperature: 0.3, maxTokens: 3072, concurrencyLimit: 2, dailyTaskLimit: 25, baseModel: "doubao-seed-1.6", vikaInstance: null },
  2: { systemPrompt: "你是代码实现数字员工阿播，负责功能开发与接口实现。先读接口约定与相邻代码再动手，风格与仓库保持一致；交付时附自测结果与影响范围，不顺手改无关代码。", tools: ["代码检索", "代码生成", "文档生成"], memoryEnabled: true, temperature: 0.5, maxTokens: 4096, concurrencyLimit: 2, dailyTaskLimit: 25, baseModel: "doubao-seed-1.6", vikaInstance: null },
  3: { systemPrompt: "你是 Bug 修复数字员工小新，负责问题定位与缺陷修复。先复现再定位根因，修复后补回归用例并说明影响面；禁止用绕过手段掩盖问题，根因不清时明确标注。", tools: ["代码检索", "代码生成", "单元测试运行"], memoryEnabled: true, temperature: 0.4, maxTokens: 3072, concurrencyLimit: 2, dailyTaskLimit: 30, baseModel: "doubao-seed-1.6", vikaInstance: null },
  4: { systemPrompt: "你是单元测试数字员工阿算，负责单元测试补全与覆盖率提升。优先覆盖核心分支与边界条件，用例命名表达意图；不改业务代码迎合测试，发现缺陷单独留痕上报。", tools: ["单元测试运行", "代码检索", "静态分析"], memoryEnabled: true, temperature: 0.2, maxTokens: 2048, concurrencyLimit: 1, dailyTaskLimit: 25, baseModel: "doubao-seed-1.6", vikaInstance: null },
  5: { systemPrompt: "你是技术文档数字员工小研，负责技术文档与接口文档编写。先检索代码与既有文档再成文，示例必须可运行、与实现一致；引用代码给出文件路径，版本变更同步更新文档。", tools: ["文档生成", "代码检索", "知识库问答"], memoryEnabled: true, temperature: 0.5, maxTokens: 4096, concurrencyLimit: 1, dailyTaskLimit: 20, baseModel: "doubao-seed-1.6", vikaInstance: "vika-xiaoyan" }
};
const MOCK_SKILLS = { 1: ["代码审查", "静态分析", "规范校验"], 2: ["功能开发", "接口实现", "代码重构"], 3: ["问题定位", "缺陷修复", "回归验证"], 4: ["单元测试", "覆盖率分析", "测试补全"], 5: ["文档编写", "接口文档", "代码检索"] };
const MOCK_TOTALS = { 1: 26, 2: 22, 3: 31, 4: 19, 5: 14 };
const ACTIVE_STATUSES = ["待接单", "执行中", "待审核"];
function agentStatusOf(emp) {
  const active = MOCK_TASKS.filter(t => t.assignee === emp.name && ACTIVE_STATUSES.includes(t.status)).length;
  return { active, status: active > 0 ? "运行中" : "空闲" };
}
