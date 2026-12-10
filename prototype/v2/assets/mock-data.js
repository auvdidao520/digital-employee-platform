/* v2 原型模拟数据（不接真实接口）。含一条安全渲染演示数据：标题与留言中的
   HTML 片段必须以纯文本呈现，若被渲染成元素即说明渲染通道不安全。 */
window.MOCK = {
  me: { name: "auv", role: "空间主人" },
  opsMe: { name: "opsadmin", role: "运营管理员" },
  tasks: [
    { id: 101, title: "订单服务超时 Bug 定位与修复", content: "订单服务在高峰期出现间歇性超时，需要定位根因并给出修复与回归结果。", status: "执行中", assignee: "码上行", assigneeRole: "编码", priority: "高", skill: "故障定位", created: "12-01 09:12", deadline: "12-01 18:00", stage: 60 },
    { id: 102, title: "给支付回调接口补单元测试", content: "覆盖签名校验失败、重复回调、金额不一致三类分支。", status: "待审核", assignee: "验真章", assigneeRole: "测试", priority: "中", skill: "单元测试", created: "11-30 16:40", deadline: "12-01 12:00", stage: 80 },
    { id: 103, title: "审查 PR #812 的权限校验改动", content: "重点看越权与会话失效两条路径。", status: "待接单", assignee: "审小慎", assigneeRole: "审查", priority: "高", skill: "代码审查", created: "12-01 08:55", deadline: "12-01 15:00", stage: 40 },
    { id: 104, title: "用户服务接口文档补齐错误码表", content: "把现有错误码与触发条件整理成表，沉淀到知识库。", status: "已完成", assignee: "码上行", assigneeRole: "编码", priority: "低", skill: "技术文档", created: "11-29 10:03", deadline: "11-30 18:00", stage: 100 },
    { id: 105, title: "双十一压测脚本 <img src=x onerror=alert(1)> 复盘", content: "标题含 HTML 片段，用于验证安全渲染：应以纯文本显示。", status: "待派发", assignee: null, assigneeRole: null, priority: "中", skill: "性能测试", created: "12-01 09:40", deadline: "12-02 18:00", stage: 20 }
  ],
  /* 任务 101 的协作记录：source 取值 platform / sim / vika，决定来源标签 */
  steps101: [
    { time: "09:12", text: "Router 派单：技能「故障定位」匹配，码上行当前负载 1/3，近 7 日同类任务平均分 92.4，派给码上行。", source: "platform", kind: "dispatch" },
    { time: "09:15", text: "已复现：压测脚本下单接口 P99 从 240ms 升至 3.1s，线程池队列打满。", source: "vika", kind: "step" },
    { time: "09:31", text: "定位到库存预留的同步调用未设超时，下游抖动时线程被占满。", source: "vika", kind: "step" },
    { time: "09:48", text: "（平台内模拟预演）改异步补偿方案的回归范围预演完成，未调用真实执行。", source: "sim", kind: "step" }
  ],
  comments101: [
    { author: "auv", time: "09:20", text: "先保线上，修复窗口放到中午低峰。" },
    { author: "码上行", time: "09:36", text: "收到。另注意留言里的 <b>加粗</b> 与 \"引号\" 应按原文显示，不要被当成格式。" },
    { author: "数字领导", time: "09:50", text: "进度同步：根因已定位，修复方案评审中，预计 11:30 提交审核。" }
  ],
  perf101: null,
  perf104: { total: 95.8, quality: 96, efficiency: 94, business: 95, compliance: 98, cost: 93 },
  employees: [
    { name: "码上行", role: "编码", status: "运行中", current: "订单服务超时 Bug 定位与修复", currentStatus: "执行中", load: 1, limit: 3, today: 2, total: 41, avg: 92.4, skills: ["故障定位", "Java", "性能优化"] },
    { name: "审小慎", role: "审查", status: "运行中", current: "审查 PR #812 的权限校验改动", currentStatus: "待接单", load: 1, limit: 2, today: 1, total: 35, avg: 90.1, skills: ["代码审查", "安全"] },
    { name: "验真章", role: "测试", status: "空闲", current: null, currentStatus: null, load: 0, limit: 3, today: 1, total: 28, avg: 88.7, skills: ["单元测试", "接口测试"] },
    { name: "巡小夜", role: "巡检", status: "已停用", current: null, currentStatus: null, load: 0, limit: 2, today: 0, total: 12, avg: 85.3, skills: ["静态分析"] }
  ],
  ranking: [
    { name: "码上行", role: "编码", q: 96, e: 94, b: 95, c: 98, cost: 93, total: 95.8, delta: 1 },
    { name: "审小慎", role: "审查", q: 93, e: 90, b: 91, c: 96, cost: 89, total: 92.0, delta: -1 },
    { name: "验真章", role: "测试", q: 90, e: 92, b: 88, c: 94, cost: 90, total: 90.6, delta: 0 }
  ],
  schedules: [
    { name: "每日代码巡检", cycle: "每天 9:00", cron: "0 0 9 * * *", taskTitle: "巡检主仓库静态分析告警", assignee: "Router 派单", last: "12-01 09:00", next: "12-02 09:00", enabled: true },
    { name: "依赖漏洞扫描", cycle: "每周一 9:00", cron: "0 0 9 * * 1", taskTitle: "扫描依赖 CVE 并出报告", assignee: "巡小夜", last: "11-24 09:00", next: "12-08 09:00", enabled: false }
  ],
  knowledge: [
    { title: "下游调用必须设超时与熔断", cat: "编码规范", src: "任务沉淀 · 码上行 · 任务「订单服务超时 Bug 定位与修复」", time: "12-01 09:52", body: "所有同步下游调用必须显式设置连接与读取超时，并接入熔断；禁止使用默认值裸奔。" },
    { title: "重复回调幂等三件套", cat: "常见 Bug 模式", src: "来源 Vika · 验真章", time: "11-30 17:20", body: "幂等键 + 状态机校验 + 唯一索引，三者缺一不可；只靠前端防重提无效。" },
    { title: "错误码分段约定", cat: "接口约定", src: "手动新增", time: "11-29 11:05", body: "4xxxx 客户端问题，5xxxx 服务端问题，业务码在文档中逐项登记触发条件。" }
  ],
  feed: [
    { time: "12-01 09:50", text: "数字领导同步了任务「订单服务超时 Bug 定位与修复」的进度" },
    { time: "12-01 09:12", text: "任务「订单服务超时 Bug 定位与修复」已派给码上行" },
    { time: "11-30 18:22", text: "任务「用户服务接口文档补齐错误码表」验收通过，综合 95.8 分" },
    { time: "11-30 16:40", text: "新任务「给支付回调接口补单元测试」已创建" }
  ]
};
