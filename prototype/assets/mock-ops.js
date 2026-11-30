// 运营控制台 Mock 数据：字段与 /api/ops/* 接口一致，后端接入时按同名字段替换
const MOCK_OPS_OVERVIEW = {
  userCount: 3, spaceCount: 2, dailyActive: 1, employeeCount: 5, taskCount: 6,
  serverStatus: "运行中",
  taskTrend: [
    { date: "2026-11-24", count: 0 }, { date: "2026-11-25", count: 0 },
    { date: "2026-11-26", count: 0 }, { date: "2026-11-27", count: 0 },
    { date: "2026-11-28", count: 0 }, { date: "2026-11-29", count: 2 },
    { date: "2026-11-30", count: 4 }
  ]
};
let MOCK_OPS_ACCOUNTS = [
  { id: 1, username: "admin", realName: "auv", role: "主管", accountType: "OWNER", status: "启用", mustChangePwd: false, lastLoginTime: "2026-11-30 21:58", createTime: "2026-11-30 08:00" },
  { id: 2, username: "viewer", realName: "访客", role: "查看者", accountType: "OWNER", status: "启用", mustChangePwd: false, lastLoginTime: null, createTime: "2026-11-30 08:00" },
  { id: 3, username: "opsadmin", realName: "平台运营", role: "平台管理员", accountType: "OPS_ADMIN", status: "启用", mustChangePwd: false, lastLoginTime: "2026-11-30 22:40", createTime: "2026-11-30 08:00" }
];
const MOCK_OPS_SPACES = [
  { ownerId: 1, ownerUsername: "admin", ownerName: "auv", accountStatus: "启用", employeeCount: 5, taskCount: 6, lastActiveTime: "2026-11-30 15:10" },
  { ownerId: 2, ownerUsername: "viewer", ownerName: "访客", accountStatus: "启用", employeeCount: 0, taskCount: 0, lastActiveTime: null }
];
const MOCK_OPS_MONITOR = {
  serverStatus: "运行中", dbStatus: "连通", vikaSyncEnabled: false, checkTime: "2026-11-30 22:45:00",
  jobRuns: []
};
let MOCK_OPS_AUDIT = [];
let MOCK_REGISTRATION_OPEN = true;
