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

## 本地运行

环境：JDK 8+（开发验证使用 JDK 17）、Maven 3.6+、MySQL 8、Tomcat 9。

1. 建库建表并导入种子数据（MySQL 中依次执行）：
   - `sql/schema.sql`（建库 digital_employee 与八张表）
   - `sql/seed.sql`（员工、任务 101-106、绩效历史与默认评分规则）
2. 按本地 MySQL 修改 `src/main/resources/db.properties` 的账号密码（默认 root/root 占位）。
3. 打包并部署：`mvn package -DskipTests`，将 `target/digital-employee-platform.war` 复制到 Tomcat 的 `webapps/`，启动 Tomcat。
4. 访问 `http://localhost:8080/digital-employee-platform/`，默认账号 **admin / 123456**（种子数据，另有查看者账号 viewer / 123456）。

## 后端结构（SSM）

- 配置：`WEB-INF/web.xml`（DispatcherServlet + 编码过滤器）、`spring.xml`（数据源 / SqlSessionFactory / Mapper 扫描 / 事务）、`spring-mvc.xml`（注解驱动 / 视图解析器 / 静态资源 / 登录拦截器）
- 分层：`controller`（页面路由 + `/api` JSON 接口）→ `service`（含 RouterService 派单、PerformanceService 绩效）→ `mapper`（接口 + `resources/mapper/*.xml`）→ MySQL
- 页面：`WEB-INF/views/*.jsp`，由前端原型改写，数据全部走契约 v1 的 `/api` 接口（fetch 渲染），原型目录 `prototype/` 保留为原型阶段产物
- 接口契约见 Issue #1 评论区（契约 v1）
