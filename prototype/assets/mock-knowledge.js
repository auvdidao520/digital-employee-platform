// 知识库 Mock（总纲 #32 PR-C），与 SQL 种子同口径
const MOCK_KNOWLEDGE = [
  { id: 1, title: "Java 服务编码规范要点", category: "编码规范", sourceType: "手动",
    sourceEmployeeName: null, sourceTaskTitle: null, updateTime: "2026-11-28 10:00",
    content: "分层调用只向下不跨层；异常不在 Controller 吞掉，统一走全局处理；金额一律 BigDecimal；日志不打敏感字段。" },
  { id: 2, title: "支付回调重复入账的幂等防线", category: "常见 Bug 模式", sourceType: "任务沉淀",
    sourceEmployeeName: "小新", sourceTaskTitle: "支付回调重复入账 Bug 修复", updateTime: "2026-11-30 11:20",
    content: "产出：修复方案——回调入口先按支付单号查流水唯一键，命中直接返回成功；业务处理与流水写入同事务。任务背景：支付回调重复入账 Bug 修复。执行轨迹：小新接单 → 定位回调无幂等校验 → 唯一键 + 事务修复 → 回归 28 条通过 → 小惟审查通过 → 主管审核通过，绩效结算完成" },
  { id: 3, title: "用户中心接口 v2 约定", category: "接口约定", sourceType: "任务沉淀",
    sourceEmployeeName: "阿播", sourceTaskTitle: "用户中心接口 v2 实现", updateTime: "2026-11-30 10:05",
    content: "统一响应 {code,msg,data}；分页参数 page/size；错误码 4xxxx 客户端问题、5xxxx 服务端问题；字段命名下划线。" },
  { id: 4, title: "PR 批量审查复盘：三个共性问题", category: "复盘经验", sourceType: "任务沉淀",
    sourceEmployeeName: "小惟", sourceTaskTitle: "仓储模块 PR 批量审查", updateTime: "2026-11-29 19:30",
    content: "仓储模块 18 个 PR 打回 3 个，共性问题：异常处理缺失、并发下共享变量未加保护、日志级别滥用。已同步到审查规则清单。" },
  { id: 5, title: "代码审查问题分级口径（P0–P3）", category: "编码规范", sourceType: "Vika 回流",
    sourceEmployeeName: "小惟", sourceTaskTitle: null, updateTime: "2026-11-30 09:40",
    content: "P0 阻断合并（数据损坏/安全）；P1 必须改（逻辑错误）；P2 建议改（可维护性）；P3 仅记录（风格）。由代码审查智能体经 Vika 回流。" }
];
