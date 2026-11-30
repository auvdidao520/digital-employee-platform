// Mock 数据：字段与 Issue #1 接口契约 v1 对齐，后端接入时按同名字段替换
const MOCK_SUMMARY = {
  employeeCount: 12, taskCount: 86, finishRate: 91.2, avgScore: 86.4,
  statusDist: [
    { status: "待派发", count: 5 }, { status: "待接单", count: 8 },
    { status: "执行中", count: 17 }, { status: "待审核", count: 6 },
    { status: "已完成", count: 50 }
  ],
  recentTasks: [
    { id: 101, title: "订单服务代码审查", employeeName: "小惟", status: "执行中", score: null },
    { id: 102, title: "用户中心接口 v2 实现", employeeName: "阿播", status: "待审核", score: null },
    { id: 103, title: "支付回调重复入账 Bug 修复", employeeName: "小新", status: "已完成", score: 92 },
    { id: 104, title: "仓储模块 PR 批量审查", employeeName: "小惟", status: "已完成", score: 88 },
    { id: 105, title: "结算模块单元测试补全", employeeName: "阿算", status: "待接单", score: null }
  ]
};
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
