# 人工智能数字员工任务协作与绩效评估平台

《Web 服务器端开发》期末大作业。基于 SSM（Spring + Spring MVC + MyBatis）框架开发。

平台以 OpenViking SuperAgent（OVSA）为数字员工原型：原生模式一空间一 OVSA 实例，数字员工是业务岗位，不是固定 Worker 槽位。现阶段仅限单账号演示，#67/#70 尚未完成。整体分四层：

1. **交互层 — 数字领导会话（首页）**：用户向 Vika Router 提交任务，由 Vika Worker 执行。右侧工单列表进入任务详情，查看派单、执行步骤、留言和审核记录。
2. **管理层 — 本平台（SSM）**：Router 派单（技能匹配、当前负载、历史绩效加权）、任务状态机（待派发 → 待接单 → 执行中 → 待审核 → 已完成）、全流程留痕（子任务、执行步骤、留言、产出），以及数据总览与绩效看板。
3. **执行底层 — Vika（OVSA）**：已绑定的数字员工即 Vika 实例，任务经 VikingBot Gateway 的 Chat API 下发执行、执行事件回流，上下文由 OpenViking 承载；未绑定员工走平台内流转（见下「Vika 接入」一节）。
4. **绩效评估**：指标体系参考 DeepEval 式评估维度（最终回复质量、步骤级工具调用正确性、轨迹评估），落到本平台五维加权模型（质量 35%、效率 20%、业务结果 20%、可靠性与合规 15%、成本效益 10%）；任务验收时自动结算，绩效分回流 Router 影响后续派单，形成闭环。口径说明：DeepEval 是指标设计参考，**DeepEval 独立 PoC 已合入，尚未接入真实业务绩效结算**，结算是 QLExpress 公式引擎按可配置公式执行的。

Node.js 迁移版提供独立的登录与个人空间入口。见 [Node.js 本地启动与测试](node-platform/README.md)。

## 开发流程

本仓库遵循 OpenViking 仓库的贡献规范（见 CONTRIBUTING.md）：
先 Issue 定设计边界，再小步 PR，逐个 Code Review 后合并。

## 技术栈

- 后端：Spring + Spring MVC + MyBatis（SSM），Maven 构建
- 数据库：SQLite（嵌入式单文件，启动自动建表灌种子）
- 前端：JSP + Bootstrap + ECharts
- 评估扩展：QLExpress 公式引擎（绩效结算）；评估指标体系参考 DeepEval 的评估维度，未集成其本体

## 本地运行

环境：JDK 8+（开发验证使用 JDK 17）、Maven 3.6+、Tomcat 9。**不需要安装任何数据库**：
数据源为 SQLite 嵌入式数据库（单文件、零服务、零账号），应用首次启动时自动建表并导入种子数据。

1. 打包：`mvn package -DskipTests`，将 `target/digital-employee-platform.war` 复制到 Tomcat 的 `webapps/`，启动 Tomcat。
2. 访问 `http://localhost:8080/digital-employee-platform/`，默认账号 **admin / 123456**（种子数据，另有查看者账号 viewer / 123456；运营管理员账号 **opsadmin / 123456** 登录后进入运营控制台，见下节）。
   **生产警示：以上均为公开的演示默认密码，绝不可直接用于生产环境。** 上线前必须逐个修改种子账号密码，并处理 #49 的强制改密落地（must_change_pwd 在被运营重置后已置位，须由登录强制改密流程消费），在此之前不得开放公网注册与访问。密码存储为 PBKDF2-HMAC-SHA256（600_000 次迭代，对齐 OWASP Password Storage Cheat Sheet 现行推荐），种子口令以哈希入库。
3. 数据文件落在 Tomcat 工作目录的 `data/dep.db`，重启不丢；想恢复初始数据，停服后删掉该文件再启动即可（会自动重新建表灌种子）。

为什么选 SQLite 而不是 PostgreSQL：PG 仍需独立安装并常驻数据库服务，违背本项目「零安装、部署即跑」的目标；SQLite 随应用走，最贴合课程演示与单机部署。如需切回 MySQL：把 `pom.xml` 的驱动依赖换回 mysql-connector-j、改 `src/main/resources/db.properties` 的 driver/url/账号密码即可，十六张表的结构语义不变（建表与种子脚本以 `src/main/resources/sql/schema.sql`、`seed.sql` 为唯一事实源，换方言时改此二文件；仓库根目录的旧副本已于 Issue #52 删除）。

## 数字领导的原生工单接入

数字领导是 Vika Router。网页提交需求后，平台登记工单，通过 External Connector 0.2 交给 Router。Vika Worker 执行，平台按实际状态和产出更新工单。网页对话按账号保存在 SQLite。

在 Tomcat 的 `conf/dep-vika.properties` 中配置环回桥接进程和获准派工的网页登录账号。**这是独立单 OWNER 演示库**：配置原生桥接后其他 OWNER 的全部业务页面/API 暂时拒绝访问；已有原生记录时不得通过关闭桥接或更换账号解除限制。不要在混有其他用户私有数据的旧共享库启用。运营面维持仅聚合权限。该临时限制不是 #67/#70 的多租户隔离。

```properties
dep.vika.bridge-url=http://127.0.0.1:18498
dep.vika.username=admin
dep.vika.bridge-token=<与桥接进程 DEP_BRIDGE_TOKEN 一致的至少32字符随机值>
```

桥接进程必须配置 `DEP_BRIDGE_TOKEN`，不提交真实 token；它是平台与桥接之间的认证凭据，不是 Vika/OV 凭据。运行时数据目录内 `.dep-binding-id` 随同原生数据库保存，替换/恢复数据库时必须轮换标记；旧工单禁止跨绑定重投。工单已登记不代表已建单，原生 SQLite `done`、草稿与未分类回传仅为待核对证据，暂不自动进入待审核，需在工单详情中查看原生草稿与未分类持久化回传，人工核实全部原生工单已结束，选择实际最终成果；系统重新读取证据并比对快照、回传键和正文哈希，确认后才进入业务审核。人工核对记录操作者、时间、证据快照哈希、所选回传键及结果哈希。该核对是当前时点的人工确认，不证明 Router 后续不再建单；正式闭环仍依赖 #69。绩效仍待 #74。浏览器派工要求 HTTPS 或 localhost（Web Crypto 与会话存储用于稳定请求标识）。

## 测试

在项目根目录运行 `mvn test`。各冒烟测试类使用 JUnit 独立临时 SQLite 数据库，保留真实 Spring/MyBatis 初始化及重启验证；测试结束后清理临时文件。测试不删除或修改默认 `data/dep.db`，后台定时器禁用，Vika 接入测试只使用 fake client。

## 运营控制台（Issue #30）

平台管理员账号 **opsadmin / 123456**（演示密码，上线须改）登录后进入运营控制台（左侧分区导航：总览 / 账号管理 / 空间管理 / 运行监控 / 审计日志 / 系统设置），不进入任何个人空间；普通账号访问运营页面与 `/api/ops/*` 接口会被明确拒绝（403）。

可见边界是硬设计：管理员**看量不看内容**。运营接口只提供元数据与聚合——平台总量（注册用户、个人空间、今日活跃、任务量趋势）、单空间规模数（员工数、任务数、最近活跃）、账号元数据与运行健康（应用/数据库连通性自检、定时任务执行记录）；会话原文、任务详情、留言、知识库正文、绩效明细、员工配置在接口层没有任何读取路径，账号列表也不返回密码字段。

运营动作：账号停用/启用（停用后该账号不可登录，运营管理员账号不可停用）、重置密码（重置为 123456 并标记下次登录须改密）、系统设置里的开放注册开关（关闭后注册页与注册接口一律拒绝）。管理员的每个动作都会写入审计日志（`ops_audit_log`，控制台内只读查看）；普通用户侧不产生此日志。以排障名义查看空间内容不在本期范围：设计立场是须用户授权、临时、留痕。

## Vika 接入（协作执行层，Issue #14）

架构位置：平台负责派单、秩序与绩效评估，**协作的执行由 Vika（OpenViking SuperAgent / VikingBot）承担**。适配层位于 `service/vika` 包，与既有协作、绩效代码解耦，绩效引擎不改动。

对接面来自 OVSA 真实代码（调研结论见 Issue #14 评论）：OVSA 没有专门的「提交任务」API，任务即会话消息——经 VikingBot Gateway 的 HTTP Chat API 下发，会话与执行记录经其会话接口回流：

| 用途 | 接口（Gateway 默认 `127.0.0.1:18790`） |
|---|---|
| 健康检查 | `GET /bot/v1/health` |
| 建会话 | `POST /bot/v1/sessions` |
| 下发任务（同步，返回即执行结束，响应含执行事件） | `POST /bot/v1/chat` |
| 拉会话记录（消息级对账回收） | `GET /bot/v1/sessions/{id}` |

鉴权：Gateway 非本机监听时需配置 `bot.gateway.token`，本系统下发时以请求头 `X-Gateway-Token` 发送（对应配置项 `vika.api-key`）；同机 loopback 且 Gateway 未配 token 时可留空。

> **执行隔离边界（Issue #64 / PR #67 Review 明确）**：平台的个人空间隔离只作用于平台数据（任务、员工、知识、绩效等按 `space_id` 隔离）。**legacy Vika 网关执行不具备空间隔离**：`vika.base-url` 与 `vika.api-key` 是全局共享配置，所有空间的任务都经同一个 Gateway 执行；员工的「Vika 实例标识」只是 chat 的 `user_id` 会话归属字段，不是独立 runtime、没有独立调度与数据隔离。因此 legacy 执行**仅限受控演示 / 单空间场景**，不得声称多个空间主人已拥有互相隔离的执行环境；平台数据隔离不等于执行隔离。执行面的隔离架构由 Issue #70 在 #57 设计框架下后续设计，本节口径在其落地前持续有效。

> **存量数据归属迁移（Issue #64 / PR #67 第二轮 CR）**：旧共享库升级时按证据归属——任务按创建者、子数据跟随父任务、无创建者信息的表按种子指纹认定；**无证据确认归属的数据不归任何真实空间**，而是进入隔离空间（`space_id = 0`，对全部空间不可见、待人工认领）。迁移前自动备份数据库文件（`.pre-space-v2.bak`），全部归属更新在单个事务内执行，每行决定记入 `space_attribution_log` 清单（表/行/原归属/新归属/依据）。认领路径：核对清单确认归属后，由运维按行 `UPDATE ... SET space_id = <空间主人 id>` 并补记清单一行；本期不提供认领 UI。

配置（`src/main/resources/vika.properties`）：

| 配置项 | 默认 | 说明 |
|---|---|---|
| `vika.enabled` | `false` | 总开关；关闭时系统行为与未接入时完全一致 |
| `vika.base-url` | `http://127.0.0.1:18790` | VikingBot Gateway 地址 |
| `vika.api-key` | 空 | Gateway token（见上） |
| `vika.sync-interval-seconds` | `60` | 定时回收未落库执行记录的间隔 |
| `vika.chat-timeout-seconds` | `300` | 同步 chat 读超时（真实 LLM 回合较久） |

两种模式的行为差异：

- **员工已绑定**（员工档案填了「Vika 实例标识」，种子数据中小研已绑定 `vika-xiaoyan` 作演示）：Router 派单后适配层建会话（会话 ID 存入任务）、下发任务全文、把执行事件与最终回复回流为执行步骤（标注「来源：Vika 同步」）和员工留言，任务自动转入待审核；主管审核通过后照常结算绩效。chat 回合未回收时可点任务详情页「同步 Vika 记录」或等定时同步拉回。
- **员工未绑定 / 总开关关闭**：走平台内模拟流转（手动接单、提交、审核），与接入前一致。Vika 不可达时派单不中断，失败留痕后自动降级为模拟流转。

本地真连步骤：

1. 按 OVSA 官方方式启动 Gateway：`openviking-server --with-bot`，或独立 `vikingbot gateway` 连已有 OpenViking Server；事先在 `~/.openviking/ov.conf` 配好 LLM（`bot.agents` 或根级 `vlm` 的 provider / model / api_key），否则 chat 无法真正执行。
2. 把 `vika.properties` 的 `vika.enabled` 改为 `true`，`vika.base-url` 指向 Gateway 地址；Gateway 配了 token 时把同一 token 填到 `vika.api-key`。
3. 重新打包部署，在员工档案给员工填 Vika 实例标识（作为 chat 的 `user_id` 归属会话），派一个任务给该员工即可看到真实执行轨迹回流。

验证状态（如实）：本开发环境的沙箱拦截 JVM 出站 TCP（含 loopback），socket 级联调无法在此完成；已通过的是——与真实响应同形 JSON 的解析单测，以及接口级 fake 驱动的全链路冒烟（绑定→下发→回流落库→转待审核→审核结算，见 `src/test` 下 `VikaAdapterSmokeTest` / `HttpVikaClientParseTest`）。真连请按上面三步在本地验证。

## 智能体管理（Issue #24）

数字员工即智能体：每个智能体对应一个 OVSA 实例身份（绑定与未绑定的区别见上一节），其行为由一份**可配置、可生效**的运行配置决定，配置存于独立表 `agent_config`：

- **系统提示词（system prompt）**、**启用工具**（平台工具目录共 9 项：文档检索、知识库问答、数据查询、表格处理、文档生成、消息发送、代码检索、规则校验、敏感词检查）、**长期记忆开关**、**生成参数**（temperature 0–2、maxTokens）、**并发上限**与**每日任务上限**。
- **状态是推导的，不手填**：`已停用`（管理员在控制台停用）/ `运行中`（存在待接单、执行中或待审核任务）/ `空闲`，由当前任务实时计算；控制台展示当前任务数、今日已分配、累计完成、平均绩效。
- **配置如何生效（核心机制）**：每次分配（Router 自动派单、手动指派、任务转交）都会为该任务生成一份**配置快照**（`agent_task_context`）：系统提示词、工具清单、生成参数、记忆开关，以及记忆开启时汇总的历史上下文（历史绩效平均分、累计完成、近期已完成任务标题；关闭时明确「不带入」）。快照同时以一条步骤留痕写进 `task_step`，任务详情页可查「该任务实际按什么配置执行」；绑定 Vika 的智能体，下发文本前会附带该快照的执行上下文（见 `VikaDispatchService`）。
- **上限真实生效**：分配前校验并发（当前未完成任务数）与每日上限（今日已分配数，含历史快照），超限直接拦截并说明原因；已停用智能体不进 Router 候选、也不能被手动指派。
- **手动指派与 Router 并存**：任务列表对「待派发」任务提供「选择智能体 → 指派」与「Router 派单」两个入口，指派与 Router 走同一条快照生成路径。
- **单智能体控制台**（`/agent/console/{id}`）：运行配置编辑、绩效摘要（五维条 + 历次趋势）、它的任务列表、测试运行。**测试运行是平台内模拟**（页面与接口均有标注）：按当前配置（工具、记忆、参数）拼出模拟产出并列出实际引用的上下文，不调用真实模型、不下发 Vika、不产生任务。
- 接口契约（JSON，统一 `{code,msg,data}`）：`GET /api/agents`（含推导状态与计数）、`GET /api/agents/{id}`（控制台聚合）、`GET|PUT /api/agents/{id}/config`、`POST /api/agents/{id}/activation`、`POST /api/agents/{id}/test-run`、`POST /api/tasks/{id}/assign`（手动指派）；页面 `/agent/list`、`/agent/console/{id}`，原 `/employee/list` 重定向至 `/agent/list`。契约补充已同步评论到 Issue #1。

## 后端结构（SSM）

- 配置：`WEB-INF/web.xml`（DispatcherServlet + 编码过滤器）、`spring.xml`（数据源 / SqlSessionFactory / Mapper 扫描 / 事务）、`spring-mvc.xml`（注解驱动 / 视图解析器 / 静态资源 / 登录拦截器）
- 分层：`controller`（页面路由 + `/api` JSON 接口）→ `service`（含 RouterService 派单、PerformanceService 绩效）→ `mapper`（接口 + `resources/mapper/*.xml`）→ SQLite
- 页面：`WEB-INF/views/*.jsp`，数据全部走契约 v1 的 `/api` 接口（fetch 渲染）；登录落地页为会话页（`/chat`，数字领导 Bot 会话），数据总览（`/dashboard`）为次级入口；原型目录 `prototype/` 与 JSP 同步维护
- 前端库本地化：Lucide 0.469.0 与 ECharts 5.5.1 的官方发行文件置于 `assets/vendor/`（版本见该目录 `VERSIONS.md`），页面不依赖任何 CDN；图表库缺失时图表区降级为占位空态，主体内容照常渲染
- 接口契约见 Issue #1 评论区（契约 v1）
