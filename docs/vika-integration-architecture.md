# Vika（OpenViking SuperAgent）接入架构设计

> **2026-12-02 决策更新（#88）**：用户确认每位数字员工拥有独立真实 Vika 实例。D1 一空间一实例/岗位标签、D4 意向岗位归属的旧粒度已被 [新设计](employee-vika-instance-architecture.md) 取代；本文旧粒度保留为历史，其他协议、关联、证据与回退约束继续适用。

> 对应 Issue #57。本文是设计提案，先设计、不含实现代码；设计经确认后再拆独立实现 Issue/PR。
> 源码基线（两份并列，均为已核实依据）：上游 `volcengine/OpenViking` 分支 `feat/vika`，commit `96c5e6c9e0efbb2f36176859b633126ce87dba22`（2026-11-30 核对，为该分支当日最新提交；选定依据见 1.3）；用户 fork `auvdidao520/OpenViking` 的 `feat/dingtalk-dws-group@00cb1156ec133c81fb1930ba89e886c7584856fb`（Issue #57 指定基线）。两者差异见 1.4，正文论断以两份基线共同成立者为准，只在单份成立的已标注。
> **实际部署版本待核实**：用户本机部署的 OVSA 版本与上述两份基线的关系尚未确认，联调第一步先核对（6.1 步骤 1）；在此之前，本文所有结论的适用范围限于上述两份基线源码。
> 修订记录：初版基线为上述 fork commit；2026-11-30 按用户指示切换为上游基线，正文中受影响处标注「（基线修订）」，差异逐条列于 1.4。核心设计结论（第 0 节）经复核不变。2026-12-01 按 PR #60 两轮 Review（入站确认、回传与终态分离、关联建模、#40 重新评估、基线与门槛）修订第 4、5、6、7、8、9 节，受影响处标注「（Review 修订）」。2026-12-01 按 PR #60 第三轮 Review（与 #73 FINDINGS 的公开观测面结论对齐、事件/业务尝试/工单/轮次概念统一、D2 chat 形态先行、D5/D7 宿主侧部署、D4 补 #74 DeepEval 口径）修订第 4、5、6、9 节，受影响处标注「（三轮 Review 修订）」。
> 文中关于 OVSA 的论断均标注源码路径；核对不到的写「未核实」。**本文不声称已完成真实联调**：真实联调须在用户本机 Vika 上执行（见第 6 节），沙箱内只完成了源码级核对。

## 0. 结论

0.1. 当前平台接错了对象：`HttpVikaClient` 对接的是旧 vikingbot（`bot/vikingbot/`）的会话式 chat 网关，而不是 SuperAgent daemon（`superagent/packages/daemon/`）的 Router–Worker 工单机制。两者是同一仓库里的两套不同运行时，vikingbot 没有工单、没有 worker 调度。

0.2. 接入面在本基线下优先推荐 **External Connector 0.2**（Review 修订：表述收敛为「本基线下优先推荐」——两份已核实基线中 daemon 没有 HTTP 任务提交接口、旧 vikingbot chat 已证为错误对象，故本基线下它是唯一成立的接入面；不宣称其他版本、其他分支或独立仓库不存在其他接口，其他版本须各自核对）。平台侧运行一个 connector 进程，由 SuperAgent Core 拉起为子进程，以 NDJSON over stdio 说协议 0.2；平台业务任务以 EVENT 进入 Core 的 Router（数字领导主会话），由原生 `task_create`/`task_route` 生成工单、原生 worker 执行、结果经 Core outbox 以 `action` 请求回传 connector，再由 connector 转发回平台。daemon 的 HTTP 接口（`http-api.mjs`）是只读观测面，只能用来回读状态与遥测，**不能提交任务**。

0.3. 平台随之瘦身：删除平台自建 Router 的选人职责与平台自建的执行状态推进（同步回收认果），SSM 只做业务任务记录、权限、员工管理、人工验收、绩效评估与可视化。绩效证据改接原生遥测（activity 中的 `task.*` 事件）。

0.4. 有两个前提必须先在本机确认（未核实）：用户实际部署的 OVSA 版本与两份已核实基线（fork `00cb1156`、上游 `feat/vika@96c5e6c9`，或其祖先发布 `openviking-superagent@0.5.x-preview`）的关系；部署实例的 `agents[].scheduler` 是否为 `workers`（没有它就没有工单机制，见 3.4）。另有两项未验证边界列为 #69 PoC 的明确门槛，未过门槛不得进入实现拆分（见 6.3）：事件 ID → inboundSeq 的可观测证据链是否完整（5.3）、回传 payload 能否区分普通回复/提问/中间进展/最终成果（5.4）。

## 1. 源码基线与上游核对

1.1. 本次精读的四份材料（均在上游基线 commit 中存在）：
- `superagent/docs/connector-protocol.md`（Connector Protocol 0.2）
- `superagent/docs/external-connector.md`（External Connector）
- `superagent/packages/daemon/agent/workers.md`（Router 侧 worker 调度规则，即数字领导的操作规程）
- `superagent/packages/daemon/src/http-api.mjs`（HTTP 观测接口实现）

1.2. 顺藤精读的实现代码：
- `superagent/packages/daemon/src/tasks.mjs`（工单实现：TaskManager、tasks/task_inputs/task_reports/task_rounds/task_report_deliveries 表、状态机、round 与 handover）
- `superagent/packages/daemon/src/task-commands.mjs`（`/tasks` 观测命令）
- `superagent/packages/daemon/src/connectors/protocol.mjs`（协议消息类型与校验）
- `superagent/packages/daemon/src/actions/service.mjs`（ActionService：task_create 等工具的服务端、outbox 投递）
- `superagent/packages/daemon/src/activity.mjs`（activity 事件目录与 usage 字段口径）
- `superagent/docs/scheduler.md`（scheduler 三种模式与 Workers 完整说明）
- `superagent/CONTEXT.md`（Core/Connector/Harness 术语边界）
- `superagent/packages/daemon/test/external-connector-fixture.mjs`（官方最小 external connector 示例）
- `bot/vikingbot/channels/openapi.py`（现平台实际对接的旧网关，含 `/chat`、`/sessions` 路由与 user_id 语义）

1.3. 上游基线选定（2026-11-30 对 `volcengine/OpenViking` 全量 ref 核查，`git ls-remote` 共 299 个分支、173 个 tag，逐 ref 以 `ls-tree` 验文件存在性，非凭分支名猜测）：
- 1a. 上游 main **没有** `superagent/` 目录（本节初版的这条核对无误），但 SuperAgent 在上游真实存在：299 个分支中 6 个同时含 `superagent/docs/connector-protocol.md` 与 `superagent/packages/daemon`（`feat/vika`、`feat/runtime-copilot-droid`、`feat/superagent-lark-incremental-scan`、`feat/vika-per-message-decisions`、`fix/superagent-message-events-review`、`fix/superagent-task-aware-reminders`）；173 个 tag 中 7 个含之，即发布线 `openviking-superagent@0.5.1-preview` 至 `0.5.7-preview`（GitHub Releases 同名，最新 0.5.7 于 2026-11-30 发布）。
- 1b. 选定 `feat/vika@96c5e6c9` 为基线，依据有三：其一，它是发布谱系的干线——`0.5.6-preview` 与 `0.5.7-preview` 均为其祖先（merge-base 核对）；其二，其尖端提交（2026-11-30 17:35 +0800）为全部候选中最新；其三，fork 对照基线正出自该谱系——fork 的 `superagent/` 共 490 个文件，其中 479 个与 `0.5.6-preview` 逐字节一致，fork 尖端日期（2026-11-26）介于 0.5.6（11-25）与 0.5.7（11-30）之间。即「与 fork 内容最接近的谱系」与「提交最新」在 `feat/vika` 上是同一条。
- 1c. `bot/vikingbot/`（含 `channels/openapi.py`）在上游 main、`feat/vika` 与 fork 中均存在，且 `openapi.py` 在 `feat/vika` 与 fork 间逐字节一致——这正是现平台接错的那套（第 2 节的现状判断不受基线切换影响）。
- 1d. 口径纠正：初版「`superagent/` 只存在于用户 fork」的表述作废。准确表述是：SuperAgent 已在上游以 `feat/vika` 分支与 0.5.x-preview 发布线存在，只是尚未合入 main。用户本机实际部署版本须联调前单独确认（见 6.1 第 1 步）。

1.4. 基线差异清单（fork `00cb1156` → 上游 `feat/vika@96c5e6c9`，逐文件比对）：
- 无差异（逐字节一致）：`superagent/docs/external-connector.md`、`superagent/packages/daemon/src/http-api.mjs`、`superagent/packages/daemon/src/connectors/protocol.mjs`、`superagent/packages/daemon/src/activity.mjs`、`superagent/CONTEXT.md`、`superagent/packages/daemon/test/external-connector-fixture.mjs`、`bot/vikingbot/channels/openapi.py`。故第 2 节现状判断、5.1、5.3、5.5、5.6 的源码依据不受影响。
- `superagent/docs/connector-protocol.md`：仅两处差异——`self` 提及目标的措辞精简；钉钉一节 fork 反而更新（含 DWS 群策略，是 fork 自己的在研工作，上游尚无）。协议本体（版本 0.2、事件信封、`(instance, id)` 去重、reply_route、outbox 幂等、无入站 ACK 的原文声明）在上游逐字保留。对设计结论无影响。
- `superagent/packages/daemon/agent/workers.md`：Router 规程演进——先查记忆（openviking 检索）再决定自答或建单，`task_create` 新增 `leads`（把记忆线索给 worker），另有致 owner 消息的不可见规则与报告转述前置检查。影响：5.2 对规程的概括已按上游修订；「建单是规程而非确定性 API」的结论不变。
- `superagent/docs/scheduler.md`：三处——worker 的 runtime/model/effort 设置面由 `/workers` 命令改为 `/runtime` 卡片，`/workers` 命令已移除；槽位可配置（环境变量 `OV_SUPERAGENT_WORKER_SLOTS` 默认 3、`OV_SUPERAGENT_WORKER_RESERVED_SLOTS` 默认 1，实例级持久化覆盖优先）；新增 Lark 群只读任务卡片。影响：2.2、2.7、5.4、7.4 的相关措辞已修订；scheduler 三模式、workers 前提、报告结算语义、activity 事件目录均未变。
- `superagent/packages/daemon/src/tasks.mjs`：新增 `tasks.leads` 列；`taskForMessage()` 增加线程根 `ownOnly` 细化；槽位改为 `limits()` 动态读取；`unrelayed` 报告迟到结算补口；`overview()` 增加按来源会话（chatId）作用域。状态集合、round、handover、`candidatesFor()` 关联权重均未动。影响：5.4 状态映射与第 4 节关联键设计不变。
- `superagent/packages/daemon/src/actions/service.mjs`：`task_create` 新增 `leads` 入参；freshness fence 的 `stale_decision` 拒绝改为附带引用较新输入（`saidThere`）。HANDLERS、outbox 投递与 `idempotency_key` 派生未动。影响：4.2、5.3 结论不变。
- `superagent/packages/daemon/src/task-commands.mjs`：`/tasks` 扩展到 Lark 群（只读、仅本群任务），新增 `/task <id>` 别名；owner 私聊全量视图与 Core 直答不变。影响：5.5 人工核查口径不变，仅面更宽。
- `superagent/packages/daemon/src/worker-settings.mjs`：新增槽位覆盖读写与上限（64）；设置来源注释口径改为 `/runtime` 卡片。影响：同 scheduler.md 条。
- 汇总：差异全部落在规程细化、设置面迁移与可配置化上，**无一条推翻设计结论**；External Connector 接入方式、关联键、状态映射、ACK 口径、遥测获取方式均按上游基线复核成立。

## 2. 现状错误清单

以下每条落到文件与函数。为读代码可直接确认；为基于事实的判断，已标注。

2.1. 对接对象错误：接的是旧 vikingbot，不是 SuperAgent。
- `HttpVikaClient`（`src/main/java/com/auv/dep/service/vika/HttpVikaClient.java`）调用的全部路径是 `/bot/v1/health`、`/bot/v1/sessions`、`/bot/v1/chat`；`VikaClient.java` 的类注释自认对接面为 `bot/vikingbot/channels/openapi.py` 与 `openapi_models.py`。
- 该文件属旧 vikingbot：其运行时是单个 Agent loop（`bot/vikingbot/agent/loop.py`）加会话管理（`bot/vikingbot/session/manager.py`），通读 `openapi.py` 只有 chat/session/feedback 路由，没有工单、没有 `task_create`、没有 worker 调度。
- SuperAgent 的 Router–Worker 在另一个包里（`superagent/packages/daemon/`），现平台从未与之通信。

2.2. 把同步 chat 当任务提交与成果认定。
- `VikaDispatchServiceImpl.tryDispatch()`：建会话后同步调用 `vikaClient.chat(...)` 并阻塞到响应返回，随后 `VikaSyncServiceImpl.ingestChatResult()` 把 `ChatResponse.message` 当最终成果、把响应 `events` 中的 tool_call/tool_result/iteration 当执行轨迹落库，并直接把任务推进到「待审核」。
- 原生工单是异步的：`queued → running / waiting → done|blocked|dropped|failed|stopped`，含 round（多轮请求）与报告结算（`tasks.mjs`、`scheduler.md` Workers 节）。同步请求-响应语义里没有排队、槽位（默认 3 个常规槽位 + 1 个跟进预留，上游基线起可经环境变量与实例覆盖配置，见 1.4）（基线修订）、追问等待、报告未送达重投这些概念，平台被迫在自己一侧把它们再造一遍（见 2.5）。

2.3. 把 `user_id` 冒充独立 Worker 实例。
- `VikaDispatchServiceImpl.tryDispatch()` 取员工的 `vikaInstance` 作为 `instance`，传给 `createSession(instance)` 与 `chat(sessionId, instance,...)`，即 `ChatRequest.user_id`。
- 在 `openapi.py` 的 `create_session` 实现中，`user_id` 只是写进会话记录的一个归属字段，会话按调用方的 `principal_scope` 隔离；所有「实例」共用同一个 agent loop 与同一 workspace。它不是独立 Worker、不是独立 Runtime、没有独立调度与隔离。平台「一个员工 = 一个 Vika 实例」的模型在被接对象里根本不存在对应物。

2.4. 平台自建 Router 与原生 Router 重复且互不知情。
- `RouterServiceImpl.dispatch()` 在 Java 侧按技能 50 + 负载 30 + 绩效 20 打分选人、写 `assigneeId`、写派单理由留痕。
- 原生侧派单者是 Router 主会话：它读每条输入，用 `task_create`（`trigger_ids` 为输入行的 `event=` 值）建单、用 `task_route` 把后续输入按 `owner`/`context` 路由（`workers.md`、`actions/service.mjs` 的 HANDLERS 表）。
- 平台选出的人对 vikingbot 的执行没有任何约束力（chat 只认会话），两套「派单」只有一个是真的，另一个只是平台内部记账。

2.5. 平台自建执行恢复与结果认定，是 #38/#39 的共同根源。
- `VikaSyncServiceImpl.syncTask()` 定时/手动拉取会话详情，取「最后一条 assistant 回复」认定为当前执行成果并推进状态；`ingestChatResult()` 以任务状态作「状态门」防重复。
- 这正是在平台侧重造 SuperAgent 已有的机制：原生侧结果认定是 worker 的 `task_report` 加 `task_report_deliveries` 的结算语义（报告被 Router 答复才算 settled，未答复会重投、不会丢也不会重发，见 `scheduler.md`「What the router sees」）。平台自创的状态门既挡不住旧回复污染（#38），也不是原子幂等（#39）。

2.6. 绩效证据是代理猜测，未接原生遥测。
- `ingestChatResult()` 落库的轨迹来自 chat 响应的事件计数；绩效侧再以步骤数等代理量估算（#43 所述）。
- 原生侧有真实遥测：activity 事件 `task.created / task.reopened / task.turn_started / task.turn_completed（带 usage）/ task.reported / task.ended / task.handed_back / task.runtime_switched`（`scheduler.md` 末尾清单、`tasks.mjs` 中 `recordActivity` 调用点），且 activity 元数据保留 token 计数键 `input/cachedInput/output/reasoningTokens`（`activity.mjs` 的 COUNT_KEY）。平台一样都没接。

2.7. 执行上下文靠拼消息文本冒充配置（与 #42 同根）。
- `VikaDispatchServiceImpl.buildTaskMessage()` 把 `agent_task_context` 的执行上下文快照拼在任务文本最前面下发。在旧 chat 接口下这只是提示文本；在原生侧，worker 的 runtime/model/effort 由 worker settings（上游基线起经 `/runtime` 卡片设置、存储在 `worker-settings.mjs`；旧 `/workers` 命令已移除）（基线修订）决定，平台文本同样不能强制。哪些是平台约束、哪些是提示、哪些是原生设置，须按第 5.5 与第 7 节口径重新标注。

2.8. 「会话即任务」的身份模型错误。
- 平台以 `task.vika_session_id` 一对一绑定任务与 vikingbot 会话，`syncTask()` 依赖会话拉记录。
- 原生模型是：事件（connector event）→ 工单（task，短编号 `t<N>`，`tasks.mjs` 的 `nextId()`）→ round（每轮请求）→ worker 内部 session（可丢失、可 handover 到另一 runtime 后从任务记录重建，平台不应持有）。平台要持有的只有工单编号与关联键（第 4 节）。

2.9. 部署前提未核实：即便平台改接 connector，若用户实例的 scheduler 不是 `workers`（例如 runtime 为 Ark/DSH/OpenCode/Durable，这些 runtime 没有 worker 模式，`scheduler.md` 明示），Router 不会建工单，本设计的数据流不成立。联调第一步必须先确认（6.1）。

## 3. 职责矩阵

3.1. SuperAgent（Core + Router + Workers，`superagent/packages/daemon/`）负责：
- 输入准入：事件校验、去重（`connector_events` 账本，`(instance, id)` 唯一）、inbox 排队。
- 任务分解与派单：Router 主会话决策 `task_create`/`task_route`/`task_stop`；数字领导就是这个 Router 会话。
- Worker 调度与执行：槽位、轮次、会话检查点、失败重试、runtime 配额耗尽时的 handover、任务目录管理。
- 追问路由：`needs_user` 提问经 Router 转发到来源；答复按关联信号回到原工单同一 round 续跑。
- 结果认定与投递：`task_report`、报告结算、outbox 幂等投递、freshness fence、bot 回复熔断等全部投递路径检查。
- 观测产出：activity 事件流（任务生命周期与 usage）。

3.2. OpenViking（上下文与记忆层）负责：
- Core 唯一的 OV space：会话日志镜像、资源与记忆的读写（经 Core 的 `openviking_*` 工具）、偏好召回。
- 平台不直接读写 OV；绩效与展示所需的执行证据走 3.1 的 activity 观测面，不走 OV。

3.3. SSM 平台负责（保留并做实）：
- 业务任务记录：平台任务的标题、内容、发起人、意向岗位、验收与结算状态（平台业务状态机与原生工单状态是两套，映射见 5.4）。
- 用户与权限：空间主人账号、空间隔离、运营后台（已落地部分不变）。
- 员工管理：数字员工档案（岗位、技能标签、启停、平台侧容量口径）。**注意**：员工是业务档案维度，不再等同于任何运行时实例（见决策 D1）；岗位标签是业务分类，不是具名 Worker，员工绩效是业务归属口径而非原生 worker 的个人绩效（见 D4）。
- 人工验收：原生结果回传后进入平台「待审核」，由空间主人验收/打回；打回产生新一轮输入事件（5.4）。
- 绩效评估：五维模型与 QLExpress 结算保留，证据改接原生遥测（5.5）。
- 可视化：会话首页、四看板、运营控制台，数据来源改为关联表与遥测落库。

3.4. 平台明确不再自建（下线清单）：
- 平台 Router 的选人打分（`RouterServiceImpl.dispatch()` 的技能/负载/绩效选人）——派单归原生 Router。平台如需表达「意向岗位」，只作为事件内容中的路由事实随任务发出，不声称已派给某 worker。
- 平台侧执行状态推进与同步回收认果（`VikaSyncServiceImpl.syncTask()` 的拉会话认果、状态门）——结果认定归原生报告结算。
- 员工 ↔ vikingbot 会话的一对一绑定（`vika_session_id` 语义）——改为事件/工单关联键（第 4 节）。
- 同步 chat 下发通道（`HttpVikaClient` 的 `/bot/v1/chat`）——保留为回退通道，迁移完成后标 deprecated（第 8 节）。

3.5. 前提：目标实例须 `agents[].scheduler = "workers"`（`config.json`，或环境变量 `OV_SUPERAGENT_SCHEDULER`，启动时读一次）。setup 对 Pi/Codex/TraeX/Claude Code 运行时默认写 `workers`，其他 runtime 默认 `legacy`；Durable/OpenCode/Ark 无 worker 模式（`scheduler.md`）。

## 4. 关联键设计

四个概念先统一定义，全文按此口径计数，不得混用（三轮 Review 修订）：
- **事件（EVENT）**：平台经 connector 向 Core 提交的一条输入，身份是 `(instance, id)`，是提交与去重的单位。首次提交、追问答复、打回重提、补充要求各是一条新事件。
- **业务尝试**：平台侧对一个业务任务的提交计数，只在平台主动发起新一轮提交（首次提交、打回重提、验收后追加要求）时 +1，并体现在事件 id 与 reply_route 的 message_id 中（4.1）。追问答复是同一业务尝试内的往返，不递增业务尝试。
- **工单（task）**：原生侧由 Router 经 `task_create` 建立的执行单位，短编号 `t<N>`。一个业务输入可能产生零个、一个或多个工单（Router 可自答不建单，也可拆单），工单数与事件数、业务尝试数都不划等号。
- **轮次（round）**：原生工单内部的执行轮次。追问答复可在同一 round 续跑，打回或工单结束后收到新输入会重开新 round；round 的推进由原生机制决定，**不由平台业务尝试驱动，两者不存在固定对应关系**，只按实际观测逐条登记（8.2）。

4.1. 平台 → 原生（提交方向），键由平台 connector 生成并全程持有：
- connector `instance`：external connector 的 id（在 `config.json` 的 `externalConnectors[].id`，须与 connector 的 `spec` 中 `name` 一致；不得用保留名 lark/weixin/email/telegram/slack/qq/onebot/dingtalk/timer）。本文以 `dep` 为例，最终值待确认（D5）。
- 事件 `id`：确定性生成，格式建议 `dep-task-<平台任务ID>-a<业务尝试序号>`。同一业务尝试的传输重试必须复用同一 id（Core 按 `(instance, id)` 去重，`connector_events` 唯一约束）；每次平台主动发起的新提交（打回重提、验收后追加要求）用新 id 并递增业务尝试序号，追问答复用新 id 加独立后缀（如 `-q<序号>`，见 4.3）、不递增业务尝试序号。**禁止每次投递生成新 UUID**（`connector-protocol.md` 对事件 id 的明确要求）。
- 事件 `subject`：`{ "type": "platform_task", "id": "<平台任务ID>"}`。subject 标识「这件事」，同一平台任务的提交、答复、打回事件共用同一 subject；freshness fence 的作用域对非 chat 事件正是 `(instance, subject.type, subject.id)`。
- 事件 `reply_route`：`{ "action": "message.reply", "input": { "message_id": "<平台任务ID>:a<业务尝试序号>"}}`。reply_route 可以挂在非 chat 事件上（`connector-protocol.md` 明示，如 issue.comment 的先例），Core 会在该事件的 instance 上以「input + markdown 正文」调用该 action——这是结果回到 connector 的通道。`message_id` 的值由平台自定，是结果回传时最可靠的关联凭据。
- 事件内容：`content.title` 放任务标题，`content.text` 放任务全文与平台侧路由事实（如意向岗位，仅作事实陈述）。
- 建模纪律（Review 修订，三轮 Review 修订统一口径）：事件、业务尝试、工单、round、回传消息 ID 是五类独立对象（定义见本节开头），逐条登记进关联记录（8.2），不得互相冒充或覆盖。业务尝试只统计平台主动发起的提交，**不随原生 round 的推进而增减**：追问答复是新事件但属同一业务尝试、可在同一 round 续跑（4.3），一次业务输入也未必只产生一个原生工单（Router 可能拆单）——关联记录按实际观测到的一对多关系登记，不做一对一假设。

4.2. 原生 → 平台（回传方向），三路互相校验：
- 1a. 结果回传：worker 报告经 Router 以 `reply_message` 投递，Core 经 outbox 向 connector 发 `action` REQUEST（`payload.name = message.reply`，`payload.input` 含 4.1 的 reply_route input 与 `idempotency_key`，正文为 worker 草稿原文，Router 不改写）。connector 收到后按 `input.message_id` 解析平台任务与业务尝试序号，转发平台后端落库。`idempotency_key` 由 Core 按（决策事件 `(instance, event_id)`、目标、规范化 payload）派生，connector 与平台后端都应以它做接收去重；结果为 UNCERTAIN 的投递只在 action 声明 `idempotent: true` 时才会被 Core 以同键重试，平台 connector 应在 manifest 中如实声明（其对平台后端的转发可做成幂等，故可声明 true，此点联调时验证）。
- RESULT 时机（Review 修订）：connector 收到 action REQUEST 后，**只有在平台后端确认回传内容已持久化成功之后，才回 RESULT 成功**；持久化失败或超时则回错误/不回成功，使该次投递在 Core 侧保持未成功状态、走其既有重投与 UNCERTAIN 语义，平台再以 `idempotency_key` 幂等接住重投。不得先回成功再异步落库——那会把「原生以为已送达、平台其实没收到」做成静默丢单。
- 回传分类（Review 修订）：同一回传通道承载普通回复、提问（needs_user）、中间进展（progress，含报告在 worker 仍执行时先行投递的情形）与最终成果四类内容。平台按原生报告状态与结构化字段分类；**payload 证据不足以区分时，登记为「未确认」并保留原样，不靠正文文本猜测类别、不推进业务状态**。分类证据是否足够列为 #69 PoC 门槛（6.3）。
- 1b. 工单号回读：`task.created` 在 daemon 内部记录中带 `inboundSeq`（触发输入的序号）与 metadata 中的工单号（`tasks.mjs` 的 `recordActivity('task.created', { inboundSeq: origin.seq, metadata: { task: id } })`，两份基线一致），**但平台经 HTTP 观测面拿不到 metadata 中的工单号**：公开返回经 `store.mjs` 的 `rowToPublicActivity` 按 `PUBLIC_METADATA_KEYS` 白名单过滤，`task` 不在白名单内（#73 FINDINGS 2d 已取证）。公开面可用的只有 `inboundSeq`（公开字段）与 summary 首段的工单号文本约定（summary 形如 `"t<N> 标题"`，是文本约定而非结构化字段，取不到时保持未绑定）。平台轮询 `/api/activity`（5.6）时按（本事件绑定的 seq、summary 首段）把工单号 `t<N>` 登记进关联记录（8.2），不写 task 表的「最近值」字段覆盖历史；绑定歧义时保持未确认，不臆测。工单号是后续 `/tasks` 人工核查与状态对账的凭据。事件 ID → inboundSeq 的证据链现状见 5.3 的三态口径与 6.3 的 PoC 门槛。
- 1c. 状态对账：以 activity 的 `task.*` 事件为准绳对账（5.5），结果回传（1a）为主通道，activity 为校验与补偿通道。两者冲突时以工单终态事件（`task.ended` / 报告结算）为准，并记录差异留痕（口径待实现 Issue 细化）。注意原生终态只说明原生侧的报告结算状态，不等于平台已收到可验收正文——回传与终态的分离口径见 5.4。

4.3. 追问（worker 提问 → 人答复）的关联：
- worker 以 `needs_user` 报告提问时，工单进入 `waiting`，提问经同一回传通道到达平台（回传正文即问题，关联键同 4.2-1a）。
- 人答复时，connector 发新 EVENT：新事件 id（如 `dep-task-<ID>-q<序号>`）、同一 subject、同一 conversation 语义（如采用 chat 形态则 `message.parent_id` 指向提问消息的 id——connector 在投递提问时由 Core 返回并自存的 message_id）。
- 原生侧关联信号强度有明确实现：`tasks.mjs` 的 `candidatesFor()` 对「回复了工单消息的输入」权重最高（replies to its message = 5），其次同 thread（4）、正等待此人（4）；`taskForMessage()` 能由消息 id 反查工单。
- 答复能否被 Router 正确 `task_route` 为 `owner` 输入仍是 Router 的模型决策，平台能做的是把关联信号给足（同 subject、同 conversation、parent_id 精确指向），不能协议级保证。此点列入联调验收（6.1 第 5 步）。
- 建模补充（Review 修订）：提交事件与答复事件是两条独立事件记录，分别登记进关联表（8.2）；答复在原生侧可能同 round 续跑、也可能被建成新工单，两种结果都按实际观测登记，平台不预设。迟到到达的旧 round 报告（跨轮迟到回传）按（工单， round）校验归属，只登记不推进当前业务状态（与 7.1 的口径一致）。

4.4. 重复事件处理：
- 同 `(instance, id)` 的事件重发被 Core 在落账层去重：`store.mjs` 的 `ingest()` 按 `(connectorInstance, eventId)` 查既有入站行，重复时直接返回未插入，不重复建单、也不再产生新的 received 活动；`task_create` 还会拒绝「已被某个 live 工单作为请求持有的输入行」。
- 平台 connector 因此可以安全地做至少一次投递：本地持久化待发事件，按 5.3 的三态口径推进确认，未确认时以同 id 重发。**`message.duplicate` 不是任何一条具体事件的确认信号**（其 metadata 只有 reason，无事件 id、无 seq，conversationKey 也不是直接公开字段，见 5.3），旧版文档把它列为确认手段的表述已删除（Review 修订）。

## 5. 接入方案评估：External Connector 0.2

5.1. 形态（`external-connector.md`、`connector-protocol.md`）：
- connector 是一个独立程序，由 Core 以子进程方式拉起（`command` 为绝对路径，`shell: false`，凭据放程序自身状态、不进 `config.json` 与 args），stdin/stdout 走 NDJSON 协议 0.2，日志走 stderr。
- 生命周期由 Core 管理：`spec → check → start → action → pause → stop`；进程异常退出或 check/start 失败时 Core 以退避（5s、15s、1min、之后每 5min）自动重启，30 秒稳定运行视为恢复。
- Core 侧配置：在实例 `config.json` 加 `externalConnectors: [{ id, command, args, prompt}]` 并把 id 列入 `connectors`，重启实例生效。`prompt` 是只给该 connector 的模型规则文件（≤16384 字符展示给模型），是平台写「本来源事件一律建单」等路由规则的位置（见 5.2 的限定）。
- 边界：external connector 不能充当 Ark/Volc runtime 通向 Core 工具的路径（`external-connector.md` 明示）。

5.2. 事件输入：支持，但有两条限定。
- EVENT 信封字段完备：`id`（必填、稳定）、`connector`、`instance`、`kind`（chat 特殊值之外为自由字符串）、`occurred_at`、`subject{type,id}`（必填）、`actor`、`content{title,text,attachments}`，chat 事件另有 conversation/message/reply_route。非 chat 事件同样能唤醒 agent 并进入 runtime 输入（通用输入行保留 source/instance/kind/event/subject 语义）。
- 限定一：是否生成工单由 Router 决策，不是确定性 API。上游基线的 `workers.md` 规程是「寒暄直接答；其余先查记忆，能答则答，答不了才 task_create，并把记忆线索作为 `leads` 一并给 worker」（基线修订；fork 基线是更简单的「快速问答自答、其余一律建单」）。平台任务（写代码、改文件、跑测试等需动手的活）落在建单侧，但这是模型规程而非协议保证；平台应在 connector 的 `prompt` 文件中写明本来源 `platform_task` 事件一律建单，并把任务全文放在事件内容里供 worker 直接读取（task_create 的规程是 worker 读原始输入，Router 只给标题、≤30 词路由事实与 leads）。
- 限定二：事件形态有两种可选（chat 形态 vs 非 chat subject 事件），对 Router 决策稳定性的影响不同。定案安排（D2，三轮 Review 修订）：**先按 chat 形态完成第 6 节联调再定案**。注意 #69 PoC（PR #73）验证的是非 chat subject 事件在协议层（fake 对端）的行为，**不等于 chat 形态已验证**——chat 形态下 Router 的建单决策、追问的同 round 续跑、reply_route 的实际行为都还没有任何一端的实测证据，须以 6.1 的 chat 形态联调结果为准；若日后改用非 chat 形态，须另行联调，不得引用 chat 形态的结论。

5.3. ACK：协议层无 ACK；入站确认只能走观测口径，且分三态（Review 修订，本节按两份基线源码重写）。
- 协议消息类型只有 SPEC/REQUEST/RESULT/EVENT/STATUS（`connectors/protocol.mjs` 的 MESSAGE_TYPES），没有 ACK 类型；`connector-protocol.md` 明言：「The generic event contract does not provide an inbound ACK/replay guarantee. Connector cursor durability and Core acknowledgement are separate work」。
- 个别内置 connector 的 checkpoint 是对它自己 provider 的确认（如 DingTalk Stream 先把事件落 `state.sqlite3` 再确认其回调），不是 Core 对 connector 的确认，不得混淆。
- 已核实的可观测证据（fork `00cb1156` 与上游 `feat/vika@96c5e6c9` 两份基线一致；公开形态以 #73 FINDINGS 第 2 节的逐项取证为准，三轮 Review 修订）：
  - 公开返回的形状先说清：HTTP 观测面返回的是 `store.mjs` 的 `rowToPublicActivity` 公开行 `{id, kind, category, severity, priority, title, summary, conversationRef, sourceRef, sourceType, sourceName, turnId, inboundSeq, outboxId, status, metadata, createdAtMs}`，其中 metadata 经 `PUBLIC_METADATA_KEYS` 白名单过滤。**daemon 内部记录里有的字段，不等于公开面拿得到**——下文每条都按公开面口径表述，内部字段只作旁注。
  - `connector.event_received`：非 chat 事件首次落账时由 `store.mjs` 的 `ingest()` 记录（chat 形态时 kind 为 `message.received`，字段口径相同；被规则忽略时为 `message.ignored`）。公开行带 `inboundSeq`（Core 给这条入站输入赋的序号）与 `sourceRef`，**但不含平台事件 id 本身**（内部记录的 metadata 只有 chatType、messageType、source、eventKind、filterReason、latencyMs 等，无 event id）。内部记录另有 `eventKey = inbound:<seq>:received` 与 conversationKey，但 conversationKey 不是直接公开字段——公开面只有不透明的 `conversationRef`，其派生规则未核实，不得用作匹配依据。
  - `sourceRef` 可本地计算：无 chat 的入账行取 `opaqueRef(JSON.stringify([connector_instance, subject_type, subject_id]))`（`store.mjs` 的 `resolveActivitySource` 与 `logger.mjs` 的 `opaqueRef`，即 sha256 hex 前 12 位）。instance 与 subject 由 connector 自己选定，故期望值可本地算出——这是事件 → seq 绑定的主要依据（#73 FINDINGS 2c，PoC 的 correlate 逻辑已按此实现）。
  - `task.created`：由 `tasks.mjs` 记录，内部 metadata 为 `{task: <工单号>}`，**但 `task` 不在公开白名单内，HTTP 返回会被过滤掉**（#73 FINDINGS 2d）。公开面能用的只有同一编号空间的 `inboundSeq` 与 summary 首段的工单号文本约定（summary 形如 `"t<N> 标题"`）；取不到工单号时保持未绑定，不臆测。
  - `message.duplicate`：由 `harness.mjs` 记录，metadata 只有 `{reason: 'deduplicated'}`，**没有 inboundSeq（为 null）、没有 event id**（其 conversationKey 在公开面同样只是不透明 conversationRef）。任意一条 duplicate 都不能归属到具体事件，不能作为特定任务的接收确认；PoC 只把它记为 note。本文旧口径已删除。
  - 直连配对只存在于 daemon 内部、connector 不可达：`connector_events` 账本同行存有 seq 与 event_id、cognition journal 的 inbound 记录带完整事件信封，但都没有 HTTP 端点暴露（#73 FINDINGS 2f）。`/tasks` 详情卡能配对「工单 ↔ origin 事件 id」，仍配不到 seq，且不是 HTTP 接口，只作真实联调时的人工核对手段。
  - 重复事件在 `ingest()` 层直接返回未插入（4.4），不会再产生新的 received 活动——重发之后不会有新的确认信号出现，确认只能来自首次落账的那条活动；若它已滚出观测窗口，按下文缺口处理。
- 三态区分（平台为每条已发事件维护确认状态，三态之外不设第四种臆测态；三轮 Review 修订后措辞与 #73 FINDINGS 1b 对齐）：
  - **尚未确认（unconfirmed）**：未观测到可归属本事件的 received 活动。这是事件发出后的默认态，也是证据缺失或绑定歧义时的保留态。
  - **已收到事件（received-inferred，绑定为推断）**：观测到 `connector.event_received`（或 `message.received`），且按（sourceRef 与本事件本地计算的期望值相等、到达顺序）绑定到其 `inboundSeq`——表明 Core 已落账并赋 seq，但**不证明已建工单**（Router 可能自答或忽略）。同 subject 多个待确认事件并存、按顺序绑定不唯一时记歧义并保守处理：保持「尚未确认」。
  - **已建工单（created-observed）**：观测到 `task.created`，且其 `inboundSeq` 等于本事件在上一步绑定的 seq，工单号按 summary 首段文本约定取得并登记进关联记录（8.2）。这是观测到的建单事实，但整条链仍是推断加文本约定，**不声称事件与工单之间存在 id 级直证或「硬绑定」**。
- 事件 ID → inboundSeq 证据链的现状：两段式，**两段都不是 id 直证**。第一段（事件 → seq）靠（sourceRef、到达顺序）推断绑定（活动不含事件 id）；第二段（seq → 工单号）靠同 seq 的 `task.created` 与 summary 文本约定（结构化的 metadata.task 被公开白名单过滤）。事件 id 与 seq 的直连记录只在 daemon 内部（`connector_events` 账本、cognition journal），公开面不可得。此链的可靠性（同 subject 并发事件的可区分性、summary 约定在真实实例上的一致性）列为 #69 PoC 的明确门槛（6.3）；#73 PoC 已在协议层（fake 对端）验证绑定逻辑，真实实例上未验证（见 6.3 门槛一），未过门槛之前，实现不得把「已收到事件」当作强确认使用。
- 缺失时的处理与不确定状态保留：超时未确认 → 以同 `(instance, id)` 重发（去重保证不重复建单）；重发不改变三态判定口径；「已发出、未确认、且无法判定 Core 是否已收到」的不确定状态一直保留到观测证据到达或经人工核查关闭，禁止超时自动判失败、禁止据此推进业务状态。
- activity 游标、分页与缺口：平台把 activity 游标（after + epoch）持久化在自己一侧（随平台数据落库，不放内存）；轮询按 limit ≤100 与 nextCursor 翻页直至 hasNewer 为假。activity 的保留期限在所读代码中未确认（5.5）：游标落后于保留窗口（epoch 变化、seq 不连续、应有的 received 活动查不到）时判为**观测缺口**——缺口期相关任务标「对账中」，以 `/tasks` 与工单维度对账补偿，三态不臆测推进；缺口判定与补偿细则列入实现 Issue。
- 全文口径：至少一次投递 + Core 按 `(instance, id)` 去重 + 平台幂等落库。**不承诺 exactly-once**，报告与 README 须如实表述。

5.4. 状态映射表（原生工单状态/报告状态 → 平台业务状态）：
平台业务状态机保留（待派发→待接单→执行中→待审核→已完成），按下表由原生侧驱动；新增平台状态以承接原生语义（待答复、执行受阻、执行失败、已关闭（无需处理）、已停止），新增方案已获确认（D3）。

三维分离总则（Review 修订，本表的前提）：**原生终态、回传状态、人工验收是三个独立维度，分别记录、互不冒充。**
- 原生终态：工单在原生侧的报告结算结果（done/blocked/failed/dropped/stopped），由 activity 的 `task.*` 事件对账得知。它只说明原生侧结束了，**不代表平台已经收到可验收的成果正文**——原生允许中间报告（progress）、在 worker 仍执行时先行投递的报告、多轮报告与未送达重投，done/task.reported 与「平台手里有正文」之间没有协议级等号。
- 回传状态：每条回传按关联记录登记为 已收到未确认 / 已持久化 / 未确认（分类证据不足，见 4.2-1a）/ 迟到（旧 round，只登记不推进）。
- 人工验收：空间主人对已持久化成果的验收/打回，是平台自己的状态维度，只由人的动作推进。
- **进入「待审核」的唯一条件**：与当前业务关联的**最终成果**回传到达且已在平台持久化成功（4.2-1a 的 RESULT 成功即以此为准）。仅观测到原生 done 而回传未到或未持久化时，平台停留在执行中并标「终态待回传」，不进待审核、不触发结算。

| 原生侧 | 含义（源码） | 平台业务状态 | 平台动作 |
|---|---|---|---|
| （事件已发、未观测到 task.created） | 已提交待 Router 决策 | 待派发 | 观测确认后推进 |
| task `queued` | 等 worker 槽位（默认 3 常规 + 1 跟进预留，均可配置）（基线修订） | 待接单 | — |
| task `running` | worker 正在某一轮执行 | 执行中 | 记录 turn_started 时间 |
| 报告 `progress` | worker 中间进展（task_reports，state=progress） | 执行中 | 落 task_step 留痕，不推进状态 |
| task `waiting`（报告 `needs_user`） | worker 提了一个问题，等人答复，同 round 续跑 | 待答复（新增） | 问题回传展示，答复走 4.3 |
| task `done`（报告 `done`） | 本轮完成，原生侧报告已结算；成果正文经回传通道另行投递 | 仍为执行中（标「终态待回传」）；**最终成果回传且平台持久化成功后**才进待审核 | 产出落库后等人工验收；迟迟未回传则对账告警，不臆测正文 |
| task `blocked`（报告 `blocked`） | 缺权限/前置条件，本轮结束；清除障碍的输入会重开一轮 | 执行受阻（新增） | 展示受阻原因，处理后发新事件重开 |
| task `failed`（报告 `failed`） | 本轮失败结束；后续同工单输入可重开一轮 | 执行失败（新增，待人工处置） | 由人决定重试（新事件）或关闭；不自动进待审核、不自动结算 |
| task `dropped`（报告 `dropped`） | worker 判定无需处理 | 已关闭（无需处理）（新增） | 记录理由，不结算或按规则结算待定 |
| task `stopped` | 被 requester/owner 以 task_stop 停止，不可再 route | 已停止（新增） | 平台侧停止动作的回执对齐 |
| 新 round 打开（`task.reopened`） | 已结束工单收到新输入，重开一轮 | 回到执行中；新 round 只登记进关联记录，**不递增业务尝试**——业务尝试只在平台主动发起新提交（打回重提、验收后追加要求）时 +1（见第 4 节定义），round 推进与业务尝试无固定对应 | 平台「打回重做」「验收后追加要求」以新事件提交，触发 reopen 是其可能的原生结果之一，按实际观测登记 |

补充事实：round 是原生的轮次单位——打回与追问答复在原生侧都表现为 round 的推进或同 round 续跑。但平台的「业务尝试」是平台侧提交计数，**不与 round 划等号、也不随 round 推进而递增**（Review 修订，定义见第 4 节开头）：一次业务尝试可能对应零个、一个或多个工单，一个工单的多个 round 也可能源于同一次平台提交后的追问往返。映射以关联记录的实际观测为准（8.2），7.1 对 #38 的评估按此口径理解。worker 换 runtime 的 handover 不改变工单状态，只产生 `task.runtime_switched` 遥测。

5.5. 结果、Worker 状态与绩效证据的可靠获取方式：
- 结果正文：只认 4.2-1a 的回传通道（worker 草稿原文）。activity 与 `/tasks` 只作校验，不作正文来源。
- Worker/工单状态：以 activity 的 `task.*` 事件序列为准（`task.created/turn_started/turn_completed/reported/ended/reopened/handed_back/runtime_switched`）；人工核查可用 `/tasks` 与 `/tasks t<N>`（owner 私聊命令，Core 不经模型直接回答，`task-commands.mjs`）。
- 绩效遥测（替代现代理口径，回应 #43）：每工单的轮次数（`tasks.turns`，经 activity turn 事件计数）、每轮起止时间（turn_started/turn_completed 的时间戳）、token usage（turn_completed 的 usage 元数据，键口径见 `activity.mjs` COUNT_KEY）、runtime/model（`task.runtime_switched` 与工单记录）、报告状态序列（done/needs_user/blocked/failed 的出现与次数）。执行耗时与人工审核等待自此可分开：执行耗时 = turn 时间段之和，等待 = 报告到达平台至验收动作的平台侧时间。
- 与 #74 DeepEval 的关系：以上遥测与 4.2-1a 回传的实际产出、任务输入共同构成 DeepEval 自动评估的证据输入（归属与缺失口径见 D4）；activity 是遥测来源之一，不是完整执行 Trace，工具调用明细等 activity 未覆盖的证据在取得前按缺失处理，不推测补齐。
- activity 的留存与清理策略（保留多久、是否轮转）未在所读代码中确认；平台应把遥测及时转存自己的库，不依赖 daemon 长期留存。此点联调时观察确认；游标落后于保留窗口时的缺口判定与对账补偿见 5.3。

5.6. 现有 HTTP 观测接口的能力边界（`http-api.mjs`，单列）：
- 定位：文件头注释自述「Local-only observation surface… nothing here can reach the inbound pipe or the model」。
- 硬限制：仅 GET；仅 loopback 主机（127.0.0.1/localhost/::1）；同源校验（无 Origin 头时只校验 Host 为 loopback，故同机服务端程序可调，浏览器跨源不行）；非 GET 返回 405，未知路径 404。
- 端点仅三个：`GET /api/activity`（参数 limit ≤100、before/after 游标、epoch；返回 generatedAt、service{ready, subscriber, uptimeSeconds, activeTurns}、overview、sessions、activities、nextCursor、hasNewer）、`GET /health`、`GET /ready`。
- 能做：轮询 activity 做状态对账与遥测采集（5.5）、健康探活。
- 不能做：提交任务、确认事件、停止工单、改任何状态、远程（非同机）访问、推送订阅（只能轮询）。
- 部署含义（三轮 Review 修订，纠正旧口径）：loopback 约束只落在 **Vika 宿主侧的两个组件**——connector 由 Core 以子进程拉起，本就运行在 Vika 宿主机上；activity 采集器必须与 daemon 同机（或同 loopback 命名空间）才能轮询本接口。**SSM 平台后端不要求与 daemon 同机**：它与宿主侧 connector/采集器之间走平台自有通道（connector 把回传转发给平台后端、采集器把 activity 转存给平台后端），该通道是平台侧设计，不经过 http-api。故硬约束是「connector 与采集器在 Vika 宿主侧」，不是「SSM 必须同机」，报告须按此表述（见 D5、D7）。

5.7. 方案结论：External Connector 0.2 覆盖事件输入、消息回传、工单关联、观测四项需求；ACK 只有观测确认口径且分三态（5.3），建单只有规程+prompt 约束口径（5.2），回传与终态分离（5.4），三点如实标注后，方案成立，作为**本基线下优先推荐**的接入方式（Review 修订）。本基线下不存在第二候选：两份已核实基线中 daemon 没有任何 HTTP 任务提交接口，旧 vikingbot chat 已证为错误对象（第 2 节）；此判断不延伸到未核对的其他版本。

## 6. 最小真实联调方案

6.0. 说明：以下步骤须在用户本机（其部署了 Vika 且可用 Codex CLI 跑 GPT 额度的机器）执行。沙箱环境无法连接用户本机 Vika，**本设计未执行其中任何一步**；每步写明通过标准，执行后把结果回填 Issue #57。

6.1. 步骤清单：
- 步骤 1 前置核对：记录本机 OVSA 的安装来源与版本/commit；打开实例 `config.json` 确认 `agents[].scheduler == "workers"` 且 runtime 属 Pi/Codex/TraeX/Claude Code。通过标准：两项确认并记录；若 scheduler 非 workers，先改配置重启实例再继续（此动作只改用户本机配置，不改 Vika 代码）。
- 步骤 2 最小 connector：照 `test/external-connector-fixture.mjs` 的形态写一个最小 connector 程序（Node 单文件即可）：实现 spec（声明 events + actions，actions 含 message.reply 与 message.send，content 为 markdown）/check（报告 owner）/start；start 后从一个本地待发文件读一条平台任务，按 4.1 生成 EVENT 发出，**事件形态按 D2 先行口径用 chat 形态**（message.created + p2p conversation）；收到 action REQUEST 时把 payload 打印并落文件，回 RESULT 带自生成 message_id。在 `config.json` 注册 `externalConnectors`（id 待 D5 定），重启实例。通过标准：daemon 日志/activity 显示 connector 通过 check/start，事件被接受（chat 形态下出现 `message.received`，并按 5.3 口径核对公开行的 sourceRef 与 inboundSeq）。
- 步骤 3 建单与执行：发一条明确需要动手的任务（如「在任务目录写一个 hello.txt 并说明内容」）。通过标准：activity 出现 `task.created`（记下工单号 `t<N>` 与 inbound seq）；`/tasks` 能看到该工单由 queued→running；worker 在其任务目录产生约定产出。
- 步骤 4 结果回传：等工单 done。通过标准：connector 收到 `message.reply` 的 action REQUEST，payload.input.message_id 与 4.1 设定值一致、正文为 worker 草稿、`idempotency_key` 存在；connector 落文件即视为平台收到结果（本步不接平台后端，先证通道）。
- 步骤 5 追问验证：发一条必然需要澄清的任务（如「把上次那个文件改一下」，不给路径），等 worker 提问（工单 waiting，问题经回传到达 connector）。以 4.3 的关联方式发答复事件。通过标准：答复被 route 进同一工单、同一 round 续跑并最终 done；若被建成新工单或无人处理，记录现象，作为 D2（事件形态）的定案依据。
- 步骤 6 重复事件验证：把步骤 3 的事件以完全相同的 `(instance, id)` 重发一次。通过标准：工单侧无变化，不产生第二个工单、结果不重复回传（`message.duplicate` 活动可能出现，但只作旁证，不作本事件的确认，确认口径见 5.3 三态）。
- 步骤 7 重启恢复验证：在工单 running 或 waiting 时重启 daemon，再发答复或等其完成。通过标准：工单与待投递报告不丢（SQLite 持久化口径，`scheduler.md` Interplay 节）；报告在投递失败或进程重启后**可被重试投递**，接收侧（本步为 connector 落文件，下一步为平台后端）按 `idempotency_key` **幂等落库**——验收的是「可重试的交付 + 平台幂等落库」，最终不丢、不重复记账；**不是传输至多一次**，旧表述已改（Review 修订）。
- 步骤 8 观测对账：全程轮询 `GET /api/activity?after=<游标>`。通过标准：`task.*` 事件序列与工单实际状态一致，turn_completed 带 usage；记录 activity 单页上限与游标行为，作为平台轮询实现的依据。

6.2. 联调产出：每步的通过/失败与证据（activity 片段、工单号、回传 payload 样本）回填 #57；D2、D5 依据步骤 5、6 的结果定案；之后再拆实现 Issue（第 8 节只是迁移设计，不替代实现拆分）。

6.3. #69 PoC 的明确门槛（Review 修订；未过门槛不得进入实现拆分）：
- 门槛一（状态关联未验证）：事件 ID → inboundSeq 证据链（5.3）在真实实例上可复现——按（sourceRef、到达顺序）能逐条绑定 seq、再经同 seq 的 `task.created` 与 summary 文本约定取得工单号，或明确不可绑定并给出降级口径（如串行提交、加严匹配键）。现状：#73 PoC 只在 fake 对端上验证了非 chat 事件的绑定逻辑（协议层），真实实例未验证；且 5.3 的 sourceRef 可算性取自非 chat 入账行，chat 形态（D2 先行形态）下公开行的 sourceRef 口径尚未核对，同属本门槛。过门槛前，「已收到事件」不得在实现中当作强确认。
- 门槛二（结果分类未验证）：回传 action 的实际 payload 样本（6.1 步骤 4、5 取得）能逐类核对普通回复/提问/中间进展/最终成果四类的区分证据；不能区分的部分明确列出，平台对这部分保留「未确认」状态（5.4），不以文本猜测补齐。
- 门槛三（部署版本未核实）：本机实际部署版本与两份已核实基线的关系核实完毕（6.1 步骤 1），含 scheduler 为 workers 的确认。
- 验证性质分离：本文全部结论属**源码设计验证**；6.1 的执行结果属**运行验收**。两者不得互相替代——源码成立不等于运行已验收，未跑过的步骤不得以「设计如此」声称通过；报告与 README 引用时须注明是哪一类。

## 7. 对 #38–#43 的影响评估

原则：本节只给建议，不在本任务内改动这些 Issue 的状态；由用户确认后执行。

7.1. #38（转交/打回未重新执行、旧会话污染）——建议：**缩小并按新边界重写后保留**。
- 原验收中「清理旧 vikaSessionId、向新负责人下发」随旧通道下线而作废：原生侧没有「平台指定负责人 session」的概念。
- 问题的新形态：平台的转交/打回 = 向同一 subject 发新事件，触发原生 round 推进（重开一轮）或同工单续跑；旧轮结果污染由原生 round 与报告结算语义处理（每轮报告只结算本轮，`task_rounds` 各轮 origin 独立）。
- 平台侧仍需保留的实质工作：业务状态推进必须按（平台任务， 原生 round）校验，迟到的旧 round 回传不得推进当前状态——这是 #38 验收精神在新架构下的对应物，工作量显著小于原 attempt 模型自建方案。

7.2. #39（回流重复落库与部分提交）——建议：**缩小后保留**。
- 原「状态门」方案作废。新回流通道自带 Core outbox 幂等键（4.2-1a），平台侧只需：按 `idempotency_key`（及事件 id）接收去重 + 落库短事务（步骤/留言/状态一次提交）。
- 原验收「同一最终回复只落库一次」「中途异常重试后无重复」保留且更容易达成；「已失效执行尝试不得推进状态」并入 7.1 的 round 校验。

7.3. #40（转交覆盖配置快照、每日计数丢失）——建议：**保留历史审计部分，其余按新边界重新评估**（Review 修订，不再写「范围不变」）。
- 保留不变的只有历史审计需要：分配记录追加保存、当前快照与历史分配记录分离、转交不抹历史——这是平台内部数据建模问题，与接入架构正交，新架构不消除它。
- 须重新评估其一（每日额度/并发）：工单槽位与并发由 Vika 原生管（2.2、5.4），平台的每日派单额度与并发上限在原生调度下**不再是执行约束**——拦不住、也驱动不了原生执行。它们的剩余意义是平台侧业务统计与展示口径（如按岗位统计当日任务量）；原验收「A 已用每日额度不因转交而回退」应改写为历史计数可追溯的审计口径，「超限拦截」的执行语义删除还是降级，待确认后改写 #40 验收。
- 须重新评估其二（配置快照）：快照中的平台内部记录（当时岗位、技能要求、业务参数）保留留痕价值；「下发 Vika 的执行上下文」部分按 7.4 口径只是提示，其快照意义降为提示文本存档，不得声称快照能复现或约束原生执行配置。

7.4. #42（配置声明 vs Runtime 实际生效）——建议：**保留并升格为新架构的正式口径**。
- 新架构把三类分得更清：平台约束（平台自己的启停/容量/验收规则，平台执行）；给模型的提示（事件内容、connector prompt、任务文本，Router/worker 参考但不强制）；原生设置（worker 的 runtime/model/effort 由 OVSA 侧 `/runtime` 卡片与 worker settings 决定，平台只读展示，不得声称可配）（基线修订）。
- 「user_id 不等于独立实例」的表述错误随第 2.3 一并纠正到 README 与页面文案；原验收第一条（表述准确）保留，第二条（实现 Runtime 配置）在新架构下改为「不支持的项明确标注」，不追求平台侧强制。

7.5. #41（Router 技能匹配 contains 误命中）——建议：**作废，待用户确认后关闭**。
- 平台 Router 选人整体下线（3.4）后，该函数的调用方消失，缺陷随代码删除而消除；在其存续的迁移期（第 8 节阶段 0–2），该 bug 只影响旧链路的派单理由文案，不影响新链路。
- 若用户希望迁移期也修，可降为 P3 小修单独处理；默认建议随 Router 下线关闭并在 Issue 中注明原因。

7.6. #43（绩效证据：真实遥测 vs 代理评分）——建议：**保留，数据源按 5.5 切换**。
- 五维模型与 QLExpress 框架不变；成本维改用 turn usage（token）、效率维改用 turn 时间段与审核等待分离、合规维不再以转交次数充数（转交在新架构下是 round 推进，属正常机制）。
- 原三条验收全部保留且在新数据源下才真正可达；历史已结算记录不回溯重算，照原 Issue 口径。

## 8. 旧接口迁移与回退方案

8.1. 迁移分期（每期独立 Issue/PR，此处只定顺序与开关）：
- 阶段 0（现状冻结）：旧链路（`vika.enabled/base-url/api-key/sync-interval-seconds`，`HttpVikaClient`）行为不变；新增配置 `vika.mode = legacy-chat | connector`，默认 `legacy-chat`。
- 阶段 1（通道建成）：交付 platform connector 程序（随仓库分发，部署形态待 D5）与平台后端接收端（回传落库 + activity 轮询对账 + 关联字段写入）；仅在 `vika.mode=connector` 且任务无旧会话时走新通道。
- 阶段 2（灰度切换）：新任务默认走 connector；存量带 `vika_session_id` 的未完任务继续由旧 `scheduledSync` 回收至结束；两通道的结果落库都带来源标记，对账期保留。
- 阶段 3（下线）：平台 Router 选人改为意向标注（或整体删除，依 7.5 确认结果）；`HttpVikaClient` 与 `VikaSyncServiceImpl.syncTask()` 标 deprecated 并在一个版本后删除；README 与报告口径切换到第 3、5 节表述。

8.2. 数据迁移：新增**独立关联表** `task_vika_link`（Review 修订，替代旧版「task 表加三个最近值字段」的方案——最近值覆盖会丢历史，且事件/工单/round 本就不是一对一，见 4.1 建模纪律）。关联表逐条登记、不覆盖，字段至少含：平台任务 id、关联类型（提交/追问答复/打回/补充要求）、事件 id、原生 instance、原生工单号（可空，观测到 `task.created` 后回填）、原生 round（可空，按观测登记）、回传 message_id、回传 `idempotency_key`、确认状态（5.3 三态）、回传状态（5.4）、创建时间。task 表不新增覆盖式字段；页面要展示「当前工单」时从关联表取最新一条派生，不回写。`vika_session_id` 保留只读至存量任务清空。关联表为普通新表，沿用现有 DatabaseInitializer 建表机制，旧库平滑升级。

8.3. 回退（Review 修订：回退开关只影响新任务）：任一阶段把 `vika.mode` 切回 `legacy-chat`，只改变**此后新建任务**的通道选择。**已经投递 connector 的在途任务不得转 legacy-chat 重新执行**——双通道双执行会产生双份产出与状态互相污染；在途任务只能继续由 connector 通道回收至终态，或由人工明确关闭并留痕。新通道落库数据不影响旧通道读取；connector 进程可独立停用（从实例 `config.json` 移除 `externalConnectors` 并重启实例），平台其余功能（未绑定/未启用 Vika 时的平台内流转）不受影响。

## 9. 用户已确认的设计决策及实测待定项

确认记录：2026-12-01 用户明确回复「全部同意，实机测试先不管，我会用我电脑codex完成的」，见 [#57 决策记录](https://github.com/auvdidao520/digital-employee-platform/issues/57#issuecomment-7303505958)。D1、D3、D4、D6、D7 推荐口径确定；D2、D5 的先联调后定案安排确定。真实验证暂缓，不解除第 6.3 节的生产接入门槛；可先收口独立 PoC 和设计。

- D1 员工模型映射：推荐「单 SuperAgent 实例 + 岗位标签」——一个空间主人对应一个 OVSA 实例（一个 Router 即数字领导），平台员工是业务档案与绩效归属维度，任务的意向岗位随事件内容发出；备选「每员工一个 OVSA 实例」隔离最强但部署与运维成本高、与单机部署现实不符。**状态：D1 已随 #70 的 E1（一空间一 Vika 实例）由用户于 2026-12-01 一并确认**（见 PR #77 修订后的决策表），本条保留备选记录，不再待确认。
- D2 平台任务事件形态：chat 形态（message.created + p2p conversation + message/parent_id 关联）还是非 chat subject 事件（kind 自定义 + reply_route）。前者与 Router 规程贴合度高，后者语义更干净。安排已明确（三轮 Review 修订）：**先按 chat 形态执行 6.1 联调，按步骤 5 的结果定案**；#69 PoC（PR #73）跑的是非 chat 形态的协议层回归，其结果不构成 chat 形态已验证的证据（见 5.2 限定二）。 **用户已确认先联调后定案的安排；实际技术选型仍待实测。**
- D3 是否新增平台状态承接原生语义：原生 waiting/blocked/failed/dropped/stopped 在现平台五态里均无对应；建议按 5.4 新增「待答复」「执行受阻」「执行失败」「已关闭（无需处理）」「已停止」（看板与会话页各加状态徽标）。 **用户已确认推荐口径。**
- D4 绩效归属与证据口径：执行 worker 在原生侧不具名、容量与调度由 Vika 管，绩效只能归属到平台任务的意向岗位/发起通道。**岗位标签是业务分类与归属口径，不是具名 Worker 绩效**；平台员工绩效的表述不得暗示在给某个原生 worker 个人打分。补 #74 DeepEval 口径（三轮 Review 修订）：自动评估由 DeepEval 评估服务承担（#74），其输入只能是平台已实际取得的执行证据——任务输入、实际产出、工单/轮次关联、工具调用记录、执行耗时、token usage（来源见 5.5），**不得把 activity 当作完整 Trace、不得伪造缺失字段**；DeepEval 指标分数、理由与指标版本作为绩效证据的一种，与原生遥测、人工评价并列记录，归属口径与本条相同（归岗位/业务任务，不归未具名 worker），再由 QLExpress 按确认的业务规则结算。评估状态独立于执行状态与人工验收：证据缺失或指标不可用的维度保持「未评估/待人工确认」，不默认满分或零分、不静默生成综合分（#74 工程约束）。 **用户已确认推荐口径。**
- D5 connector 进程形态与 id：建议独立 Node 单文件程序随仓库 `tools/` 分发，id 用 `dep`；备选 Java 可执行 jar（由 Core 以 command 拉起，启动慢但技术栈统一）。部署位置已明确（三轮 Review 修订）：connector 由 Core 拉起为子进程，**运行在 Vika 宿主侧**，不在 SSM 侧；其向平台后端的回传转发走平台自有通道。 **用户已确认先联调后定案的安排；实际技术选型仍待实测。**
- D6 #41 的处置：建议随平台 Router 下线关闭（7.5）。 **用户已确认推荐口径。**
- D7 部署形态：**connector 与 activity 采集器部署在 Vika 宿主侧**（采集器受 http-api 的 loopback 约束，见 5.6），**SSM 平台后端可分离部署**，与宿主侧组件走平台自有通道；`/api/activity` 只能轮询、无推送。 **用户已确认推荐口径。**

## 附：本文事实来源索引

- 协议与生命周期、事件信封、去重键、reply_route、无 ACK 声明、outbox 幂等：`superagent/docs/connector-protocol.md`；消息类型集合：`superagent/packages/daemon/src/connectors/protocol.mjs`。
- External Connector 配置与限制：`superagent/docs/external-connector.md`；最小实现样本：`superagent/packages/daemon/test/external-connector-fixture.mjs`。
- Router 规程、task_create/task_route 语义、报告转述规则：`superagent/packages/daemon/agent/workers.md`。
- 工单表结构、状态集合、round、handover、关联字段（origin_event/origin_instance/origin_seq）、短编号生成：`superagent/packages/daemon/src/tasks.mjs`。
- 入站落账与去重（`(connectorInstance, eventId)` 查既有行）、`connector.event_received`/`message.received` 的记录字段（inboundSeq、eventKey、conversationKey、metadata 不含事件 id）：`superagent/packages/daemon/src/store.mjs` 的 `ingest()`；公开返回形状与 `PUBLIC_METADATA_KEYS` 白名单过滤、`sourceRef` 的 opaqueRef 派生：`store.mjs` 的 `rowToPublicActivity`/`resolveActivitySource` 与 `logger.mjs` 的 `opaqueRef`；`task.created` 的 inboundSeq 与内部 metadata 工单号（公开面被过滤，工单号只能取 summary 首段文本约定）：`tasks.mjs`；`message.duplicate` 的 metadata 只有 reason、无 seq 无 event id：`superagent/packages/daemon/src/harness.mjs`。公开面取证汇总见 PR #73 的 `tools/dep-connector-poc/FINDINGS.md` 第 2、3 节。（Review 修订补，三轮 Review 修订扩）
- scheduler 三模式、workers 前提、activity 事件目录、报告结算语义：`superagent/docs/scheduler.md`。
- HTTP 观测面端点与限制：`superagent/packages/daemon/src/http-api.mjs`。
- activity 中 task.* 定义与 token 键口径：`superagent/packages/daemon/src/activity.mjs`。
- 旧网关路由与 user_id 语义：`bot/vikingbot/channels/openapi.py`。
- 平台现状：`src/main/java/com/auv/dep/service/vika/`（HttpVikaClient、VikaDispatchServiceImpl、VikaSyncServiceImpl、VikaProperties）、`src/main/java/com/auv/dep/service/impl/RouterServiceImpl.java`。
