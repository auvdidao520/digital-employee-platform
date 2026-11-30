// 定时任务 Mock（总纲 #32 PR-B），与 SQL 种子同口径
const MOCK_SCHEDULES = [
  { id: 1, name: "每日代码巡检", cronExpr: "0 0 9 * * *", preset: "DAILY",
    taskTitle: "每日代码巡检：静态分析与坏味道扫描",
    taskContent: "对主仓库跑一遍静态分析，汇总新增告警与坏味道清单，按严重度排序留痕。",
    requiredSkill: "静态分析", assigneeId: null, assigneeName: null, enabled: 1,
    lastRunAt: "2026-11-30 09:00", nextRunAt: "2026-12-01 09:00" },
  { id: 2, name: "每周依赖与安全扫描", cronExpr: "0 0 9 * * MON", preset: "WEEKLY",
    taskTitle: "依赖版本与安全漏洞周扫描",
    taskContent: "扫描各仓库依赖版本与已知漏洞，输出升级建议清单。",
    requiredSkill: "规则校验", assigneeId: 1, assigneeName: "小惟", enabled: 1,
    lastRunAt: null, nextRunAt: "2026-12-07 09:00" }
];
const MOCK_SCHEDULE_RUNS = {
  1: [ { id: 1, scheduleId: 1, taskId: null, runTime: "2026-11-30 09:00:00",
         result: "已生成巡检任务，Router 派给小惟（技能匹配「静态分析」）" } ],
  2: []
};
const MOCK_EMPLOYEE_OPTIONS = [
  { id: 1, name: "小惟", roleType: "代码审查" }, { id: 2, name: "阿播", roleType: "代码实现" },
  { id: 3, name: "小新", roleType: "Bug 修复" }, { id: 4, name: "阿算", roleType: "单元测试" },
  { id: 5, name: "小研", roleType: "技术文档" }
];
