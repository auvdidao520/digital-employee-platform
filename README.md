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
- 数据库：SQLite（嵌入式单文件，启动自动建表灌种子）
- 前端：JSP + Bootstrap + ECharts
- 评估扩展：QLExpress 公式引擎；评估指标借鉴开源框架 DeepEval

## 本地运行

环境：JDK 8+（开发验证使用 JDK 17）、Maven 3.6+、Tomcat 9。**不需要安装任何数据库**：
数据源为 SQLite 嵌入式数据库（单文件、零服务、零账号），应用首次启动时自动建表并导入种子数据。

1. 打包：`mvn package -DskipTests`，将 `target/digital-employee-platform.war` 复制到 Tomcat 的 `webapps/`，启动 Tomcat。
2. 访问 `http://localhost:8080/digital-employee-platform/`，默认账号 **admin / 123456**（种子数据，另有查看者账号 viewer / 123456）。
3. 数据文件落在 Tomcat 工作目录的 `data/dep.db`，重启不丢；想恢复初始数据，停服后删掉该文件再启动即可（会自动重新建表灌种子）。

为什么选 SQLite 而不是 PostgreSQL：PG 仍需独立安装并常驻数据库服务，违背本项目「零安装、部署即跑」的目标；SQLite 随应用走，最贴合课程演示与单机部署。如需切回 MySQL：把 `pom.xml` 的驱动依赖换回 mysql-connector-j、改 `src/main/resources/db.properties` 的 driver/url/账号密码即可，八张表的结构语义不变（建表脚本需换回 MySQL 方言，见 git 历史中的 sql/schema.sql）。

## 后端结构（SSM）

- 配置：`WEB-INF/web.xml`（DispatcherServlet + 编码过滤器）、`spring.xml`（数据源 / SqlSessionFactory / Mapper 扫描 / 事务）、`spring-mvc.xml`（注解驱动 / 视图解析器 / 静态资源 / 登录拦截器）
- 分层：`controller`（页面路由 + `/api` JSON 接口）→ `service`（含 RouterService 派单、PerformanceService 绩效）→ `mapper`（接口 + `resources/mapper/*.xml`）→ SQLite
- 页面：`WEB-INF/views/*.jsp`，由前端原型改写，数据全部走契约 v1 的 `/api` 接口（fetch 渲染），原型目录 `prototype/` 保留为原型阶段产物
- 接口契约见 Issue #1 评论区（契约 v1）
