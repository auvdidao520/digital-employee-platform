// 绩效 Mock：五维原始分（0-100），综合分按 score_rule 权重计算，字段与契约 v1 对齐
const DEFAULT_WEIGHTS = { quality: 35, efficiency: 20, business: 20, compliance: 15, cost: 10 };
const MOCK_EMPLOYEES = [
  { id: 1, name: "小惟", role: "代码审查", dims: { quality: 90, efficiency: 92, business: 85, compliance: 94, cost: 78 }, trend: [82, 84, 83, 87, 86, 88] },
  { id: 2, name: "阿播", role: "代码实现", dims: { quality: 88, efficiency: 85, business: 90, compliance: 88, cost: 82 }, trend: [80, 83, 85, 84, 86, 87] },
  { id: 3, name: "小新", role: "Bug 修复", dims: { quality: 95, efficiency: 90, business: 93, compliance: 96, cost: 84 }, trend: [85, 88, 90, 89, 91, 92] },
  { id: 4, name: "阿算", role: "单元测试", dims: { quality: 93, efficiency: 78, business: 82, compliance: 97, cost: 88 }, trend: [84, 85, 87, 86, 88, 87] },
  { id: 5, name: "小研", role: "技术文档", dims: { quality: 86, efficiency: 80, business: 78, compliance: 90, cost: 85 }, trend: [78, 80, 82, 81, 83, 84] }
];
function totalScore(dims, w) {
  const sum = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  return Math.round(Object.keys(w).reduce((a, k) => a + dims[k] * w[k], 0) / sum * 10) / 10;
}
