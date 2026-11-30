# 人工智能数字员工任务协作与绩效评估平台

《Web 服务器端开发》期末大作业。基于 SSM（Spring + Spring MVC + MyBatis）框架开发。

平台以 OpenViking SuperAgent（OVSA）为数字员工原型：一名数字员工即一个 OVSA 实例。
系统包含两条主线：

- **任务协作**：Router 按技能、负载与历史绩效分派任务给 Worker（数字员工），
  任务全程留痕（子任务、执行步骤、留言、产出），任务详情可下钻查看 Worker 执行过程。
- **绩效评估**：任务验收时按五维加权模型自动结算绩效分（质量 35%、效率 20%、
  业务结果 20%、可靠性与合规 15%、成本效益 10%），评分公式可配置（QLExpress），
  绩效分回流 Router 影响后续派单，形成闭环。

## 开发流程

本仓库遵循 OpenViking 仓库的贡献规范（见 CONTRIBUTING.md）：
先 Issue 定设计边界，再小步 PR，逐个 Code Review 后合并。

## 技术栈

- 后端：Spring + Spring MVC + MyBatis（SSM），Maven 构建
- 数据库：MySQL
- 前端：JSP + Bootstrap + ECharts
- 评估扩展：QLExpress 公式引擎；评估指标借鉴开源框架 DeepEval
