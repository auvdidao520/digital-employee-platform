# 个人空间 → Vika 实例与 OpenViking 记忆的隔离契约（设计）

> 对应 Issue #70。本文只做设计，不含生产实现代码；实施 PR 的拆分建议在第 9 节，待 #57/#60 设计确认与 #64 归属边界（PR #67）落定后再拆，本任务不拆实现 Issue。
> 源码基线（与 #60 同）：上游 `volcengine/OpenViking` 分支 `feat/vika`，commit `96c5e6c9e0efbb2f36176859b633126ce87dba22`；用户 fork `auvdidao520/OpenViking` 的 `feat/dingtalk-dws-group@00cb1156ec133c81fb1930ba89e886c7584856fb`。本次已逐文件核对隔离相关源码（见第 2 节与附录索引）：身份核心文件 `ov-connection.mjs`、`ov-isolation.mjs` 在两份基线间逐字节一致；`config.mjs`、`ecosystem.config.cjs`、`config.example.json` 内容有差异，但每实例独立 `dataDir`/`workspace`/`ovConfig`/`port`、每 dataDir 独立 SQLite 与锁、每实例独立进程映射等隔离语义在两份基线中均成立（fork 侧已抽验对应行）。
> 凡论断均指回源码路径；核对不到的写「未核实」。**本文不声称任何真实实例验证**：双空间隔离测试计划在第 8 节，其中标注为「必须真实实例验证」的条目目前全部未验证（与 #69 的 BLOCKED 状态一致）。

## 0. 结论

0.1. **绑定模型（一句话）：一个 OWNER 个人空间，绑定恰好一个 SuperAgent 实例（一份 `agents[]` 配置、一个独立 daemon 进程、一套独立 dataDir/workspace），该实例持有恰好一个专属 OpenViking 用户身份（一份独立 `ovConfig`），平台侧每个空间运行一个专属 dep connector 进程接入该实例；空间之间不共享实例、不共享 OV 身份、不共享 connector。**

0.2. 推荐「一空间一实例」而非「多空间共用一个实例」：OVSA 的实例在源码层面就是为独立运行设计的——每实例独立进程、独立状态库、独立工作区、独立 OV 身份（第 2 节）；而单个实例内部**没有**按「空间/租户」再分区的机制：实例只有一个 Router 主会话、一个 OV 用户身份、一本工单账。让多个 OWNER 共用一个实例，等于让他们共用一个数字领导、一个记忆主体和一本工单账，平台侧再怎么按 space_id 过滤展示，执行与记忆层面的串扰都无法排除。故与 #60 的 D1 合并确认：**岗位标签是平台业务分类，不是具名 Worker；不要求、也不建议每个员工一个实例**——实例的粒度是空间，不是员工。

0.3. 隔离的强度须如实表述：同机多实例的隔离是**结构隔离**（独立进程、目录、状态库、身份），不是对主机操作者的硬安全边界——同一 OS 账号下运行的所有实例，其 dataDir 与 ovConfig 文件对该 OS 账号都可读。OV 服务端对不同 OV 用户之间的访问控制强度，本次未核实（第 2.6、8 节），是本契约最关键的未验证项。

0.4. 旧 Gateway（现 `HttpVikaClient` 全局 base-url/token + 员工 `vika_instance` 当 user_id）在本契约下**不构成任何空间的执行隔离证明**：它只有一个全局通道、一个 agent loop、一个 workspace（#60 第 2.1–2.3 节）。在隔离被真实证明前，它只允许两种存在形态：受控演示环境，或被明确授权的单个空间（见第 7 节）；其余空间对旧 Gateway 一律关闭。已投递到旧 Gateway 的任务不得静默跨环境重执行（第 7.3 节）。

## 1. 与既有工作的关系

1.1. 与 #57 / PR #60（接入架构）：本文是 #60 在「多空间」维度上的续篇。#60 回答「平台怎么接一个 SuperAgent 实例」，本文回答「多个个人空间如何各自接、互不串扰」。#60 的关联键设计（第 4 节）、状态映射（5.4）、三态确认口径（5.3）在每个空间内部原样成立，本文只在其外层加空间维度（第 4 节）。

1.2. 与 #64 / PR #67（平台数据隔离）：PR #67 已把平台业务数据按 `space_id`（= OWNER 的 `sys_user.id`）全量隔离。本文的执行隔离以它为前提且单向依赖：绑定记录以 `space_id` 为主键锚点；任务的空间归属由 #67 口径决定，执行层只消费、不重新定义。反过来，#64 不依赖本文——平台数据隔离在没有 Vika 接入时也完整成立。依赖顺序：**#67 合并落定 → #57/#60 设计确认（D1 与本文 E1 同题）→ #69 真实实例门槛 → 按第 9 节拆实现**。

1.3. 与 #69 / PR #73（PoC 取证）：PoC 已在协议层（fake 回归）证明 dep connector 的生命周期、确定性事件 id、回传先落盘后 RESULT、幂等落库与重启恢复；其 FINDINGS.md 同时证明：event ID → inboundSeq 无直连配对（只有 sourceRef + 顺序的推断绑定）、工单号只能从 activity summary 文本取得、回传正文无结构化分类字段、worker 不具名。本文的归属设计（第 4 节）按这些已证事实收紧，不假设 PoC 已证伪的能力。真实实例行为全部未验证（BLOCKED 于用户本机部署）。

## 2. 源码核对：OVSA 原生隔离能力

2.1. 实例的定义。OVSA 的「实例」是部署 `config.json` 中 `agents[]` 的一项（`superagent/config.example.json`）：每项自带 `id`、`port`、`dataDir`、`workspace`、`ovConfig`、`scheduler`、`connectors` 等字段。`defaultInstance` 只是默认指向，不是共享运行的意思。

2.2. 状态与文件的实例隔离（源码事实）：
- 每实例的状态库是自己 dataDir 下的 SQLite：`databasePath = dataDir/superagent.sqlite3`，同目录有 `daemon.lock`（防同一 dataDir 被两个 daemon 同时打开）与本地 action socket（`superagent/packages/daemon/src/config.mjs`，两基线同语义）。
- 工单账本（`connector_events`、tasks 等表）就在这本 SQLite 里——即**去重域、工单域、activity 域天然按实例分开**，两个实例之间不存在共享账本。
- 每实例有独立 `workspace`（worker 干活与产出文件的根），config 加载时校验 workspace 与 dataDir 不重叠（`config.mjs` 的 `pathsOverlap` 检查）。

2.3. 进程隔离（源码事实）：`superagent/ecosystem.config.cjs` 把 `deployment.agents` 逐项映射为独立的 pm2 daemon 应用（`daemonApps = deployment.agents.map(...)`），每实例一个进程、可独立启停重启；`scheduler` 是每实例配置，改后重启该实例生效（`superagent/docs/scheduler.md`）。`superagent/deployment-config.cjs` 为每实例构造独立进程环境，注释明确写有防「另一实例的 owner 泄漏进来」的处理（每实例身份类环境变量恒设置/恒清除）。

2.4. OpenViking 身份隔离（源码事实）：
- 每实例一份独立 `ovConfig` 文件（JSON），`superagent/packages/daemon/src/ov-connection.mjs` 的 `readOVConfig`/`OVConnection` 据此建连：字段为 `url`、`api_key`（发 `X-API-Key` 头）、`account`、`user`、`agent`（分别发 `X-OpenViking-Account`/`X-OpenViking-User`/`X-OpenViking-Agent` 头）。该文件在两基线逐字节一致。
- daemon 以**实例的 OV 用户**身份与 OV 对话：`superagent/packages/daemon/src/ov-tools.mjs` 文件头注释明示「It speaks as the instance's OV user … one connection, built from the instance's ovConfig」；`openviking_*` 工具的记忆读写都走这一条连接，记忆根是该 OV 用户自己的树（`viking://user/<id>/…` 与 `~/` 拼写）；`add_resource` 无目标时落进**实例的私有 inbox**，注释特意区分于「account 共享的 `viking://resources/` 根」。
- worker runtime 自带的 OpenViking 插件被 daemon 主动关停（`superagent/packages/daemon/src/ov-isolation.mjs`，两基线逐字节一致）：runtime 进程不能绕过 daemon、以进程身份另开一条 OV 通道——记忆访问的唯一出口是 daemon 的实例身份连接。
- OV 连接对象提供「解析已认证用户 id」的能力（`ov-connection.mjs` 中 whoami 式调用，注释「Resolves with the authenticated user id」）——绑定校验可用它核对 ovConfig 实际认证到的用户，而不只看文件里写的 `user` 字段（该字段只是提示，注释明示「an API key may authenticate a different user」）。

2.5. 由 2.4 推出的硬约束（设计判断，依据在上）：**OV 记忆的隔离边界 = ovConfig 的身份（account + 认证用户），不是 daemon 实例本身。** 两个实例若误配同一份 ovConfig，它们就是同一个 OV 用户，记忆完全互通，daemon 侧没有任何第二道分区。反之，一个实例也不可能同时持有两个 OV 身份。因此绑定模型必须把「实例 ↔ ovConfig 一对一、且不同空间 ovConfig 的认证用户互不相同」写成可校验的契约项（第 3、8 节），不能只靠部署自觉。

2.6. 未核实项（不得在实现或报告中当作已证）：
- OV **服务端**对不同用户之间的 ACL 强制强度：本次只核对了 SuperAgent 侧（daemon 如何出示身份、401/403 如何映射为错误码，见 `ov-tools.mjs` 的 `toolError`），没有审 OpenViking 服务端实现，也没有真实实例可测。服务端是否严格按认证用户隔离 `user/<id>` 树、同一 account 下不同用户能否互读，均为**未核实**。
- 同一 OV account 下的共享面：`ov-tools.mjs` 注释提到 account 共享的 `viking://resources/` 根存在；共享到什么程度、谁可写谁可读，未核实。部署口径因此要求：不同空间用不同 OV 用户是底线，是否进一步要求不同 account，列为待确认点 E2。
- 模型 runtime 的宿主级身份共享面：Codex/Claude Code 等 runtime 以宿主 OS 用户的登录态运行（如用户本机的 Codex CLI 用其 GPT 额度）；`config.example.json` 中亦可见 `dshHomeMode: "shared"` 这类 runtime 主目录共享配置。不同实例是否共用同一 runtime 主目录、额度与登录态，本次未逐 runtime 核实——这意味着「执行计费身份」在同机部署下可能是全机共享的，与空间无关；绩效的成本维不得按此冒充空间级计量（与 #60 的 D4 口径一致）。

2.7. 观测面（源码事实，承 #60 5.6）：每实例的 HTTP 观测面（`superagent/packages/daemon/src/http-api.mjs`）只绑 loopback、只读、端口即实例 `port`。平台要观测某空间的实例，必须在同机按该实例端口轮询；不存在跨实例的聚合观测端点。运营侧能拿到的至多是每实例的健康与计数（第 5 节）。

## 3. 职责矩阵

| 事项 | SSM 平台 | 平台侧 connector（每空间一个） | SuperAgent 实例（每空间一个） | OpenViking 服务 |
|---|---|---|---|---|
| 空间与账号 | 负责：OWNER 账号、`space_id` 归属（#67） | 不涉及 | 不涉及 | 不涉及 |
| 绑定关系 | 负责：绑定记录的建立、校验、启停（第 4 节） | 按绑定被拉起/停止 | 按部署配置存在 | 按 ovConfig 出示身份 |
| 任务提交 | 负责：按任务 `space_id` 选定唯一绑定，生成确定性事件 id | 负责：把本空间事件投给本空间实例，至少一次 + 同 id 重发 | 负责：落账去重、Router 建单、Worker 执行（#60 第 3 节） | 不涉及 |
| 回传归属 | 负责：按绑定校验来源后才落库（第 4.4 节） | 负责：先持久化后 RESULT（#60 4.2-1a） | 负责：outbox 幂等投递 | 不涉及 |
| 记忆读写 | **不直接读写** | 不涉及 | 负责：以实例 OV 身份经 `openviking_*` 读写 | 负责：按认证用户存取（强制强度未核实，2.6） |
| 文件产出 | 负责：回传正文落本空间任务 | 转发 | 负责：产出在本实例 workspace 内 | 资源类产出按 OV 身份存取 |
| 观测 | 负责：轮询本空间绑定实例的 activity 做对账；运营只出聚合 | 提供自身存活状态 | 提供 loopback 只读观测面 | 不涉及 |
| 凭据保管 | **不存任何 Vika/OV 凭据**（第 4.3 节） | 凭据放自身状态、不进 config 与 args（协议要求，#60 5.1） | ovConfig 与 runtime 登录态在宿主文件系统 | 校验凭据 |
| 停用/重启 | 负责：停用空间时冻结绑定、停发事件 | 随绑定启停 | 可独立于其他实例启停（pm2 每实例应用） | 不涉及 |

平台明确不做的（承 #60 3.4 并加空间维度）：不让两个空间共用一个实例做「逻辑隔离」；不以员工为粒度建实例；不在平台侧保存或转发 OV 凭据；不把旧 Gateway 的 user_id 当作任何隔离凭据。

## 4. 实例绑定模型

4.1. 绑定记录（平台侧新增普通表，建议名 `space_vika_binding`，沿用现有 DatabaseInitializer 建表机制；本节是数据设计，不是实现）：
- `space_id`（主键，= OWNER 的 `sys_user.id`，#67 口径）：一个空间至多一条绑定（一对一是契约，不是默认值）。
- `instance_id`：目标实例在部署 `config.json` 的 `agents[].id`。
- `connector_id`：本空间 connector 在该实例内的 external connector id（建议全平台统一用 `dep`——它只需在实例内唯一，跨实例同名不冲突，因为账本按实例分开，2.2）。
- `ov_account` / `ov_user`：绑定校验时由 whoami 解析到的**已认证** OV 账号与用户 id（2.4）——只存标识符，不存 api_key。
- `data_dir` / `workspace` / `http_port`：部署元数据，供平台同机轮询观测与运维定位；路径本身不是凭据，但按敏感运维信息对待，不进运营展示（第 5 节）。
- `status`：`unbound`（无绑定）/ `active`（已校验启用）/ `suspended`（停用：账号停用或人工冻结）/ `broken`（校验失败：实例不可达、身份不符等）。
- `verified_at` / `verify_detail`：最近一次绑定校验的时间与结论（校验项见 4.2）。

4.2. 绑定建立与校验（人工 provisioning，平台只记录与校验，不代建实例——拆分口径见 E6）：
- 前置（宿主侧，空间主人或部署者完成）：在部署 `config.json` 为该空间加一项 `agents[]`（独立 id、port、dataDir、workspace、scheduler=workers、独立 ovConfig 文件、externalConnectors 含本空间 connector），重启该实例生效。
- 平台校验（全部通过才置 `active`）：(a) 实例观测面 `/health`、`/ready` 可达且端口与记录一致；(b) 经该实例的 OV 连接 whoami 解析到的认证用户，与记录的 `ov_user` 一致，且与**其他任何空间绑定的 `ov_user` 都不相同**（2.5 的硬约束在此落成校验项）；(c) connector 在该实例内通过 spec/check/start 生命周期（协议层，#69 已验形态）；(d) 该空间当前无另一条 `active` 绑定。
- 校验失败置 `broken` 并留原因，不自动重试启用、不回退到其他通道。

4.3. 凭据边界：
- OV api_key 只存在于宿主上的 ovConfig 文件（安装文档口径为 0600 权限保存，见上游 `superagent/docs/installation-reference.md` 对连接配置保存的说明）；模型 runtime 的登录态在宿主 runtime 主目录。**平台数据库、平台页面、运营后台、平台日志，一律不出现这两类凭据**；平台需要「证明绑定的是谁」时只用 4.2(b) 的 whoami 标识符。
- connector 的凭据（如将来平台后端回调鉴权）放 connector 自身状态文件，不进实例 `config.json`、不进进程 args（协议明示，#60 5.1）。
- 现平台全局 `vika.api-key`（`src/main/resources/vika.properties`）是旧 Gateway 的共享凭据，与本模型冲突：迁移期只许存在于第 7 节的受控范围；connector 模式下应删除该配置项，而不是按空间复制它。

4.4. 路由与归属（任务与回传）：
- 出站：平台按任务 `space_id` 查唯一 `active` 绑定 → 交给该空间的 connector → 进入该空间实例。无绑定或绑定非 `active` 时，任务只走平台内流转（未绑定员工的既有行为），**不借用其他空间的实例、不回退旧 Gateway**（回退口径与 #60 8.3 一致并加空间维度）。
- 入站：回传到达平台后端时，先验来源 connector 所属绑定与任务 `space_id` 一致，再按 #60 第 4 节的关联键（事件 id、`reply_route.input.message_id`、`idempotency_key`）落库；来源不符的回传拒绝落库并留痕告警——这是防「A 空间实例的回传写进 B 空间任务」的平台侧第二道闸（第一道是实例账本本身分开，2.2）。
- 关联记录：#60 8.2 的 `task_vika_link` 设计加两列即可承接本文：`space_id` 与 `instance_id`（连同既有事件 id、工单号、round、确认三态）。关联记录仍逐条登记、不覆盖。
- 岗位与员工：事件内容中的意向岗位只是路由事实（#60 3.3）；同一空间内多个员工共用本空间实例与 Router，员工之间不构成隔离边界，绩效归属仍是业务口径（#60 D4）。

4.5. 停用、重启与失败时的授权边界：
- 账号停用（运营动作，#30）：该空间绑定置 `suspended`，平台停发新事件、connector 停 intake；在途工单不代删、不代停（是否经平台发 `task_stop` 由空间主人决定，运营无此权）。账号恢复后绑定恢复 `active` 前须重跑 4.2 校验。
- 实例重启：单实例重启不影响其他空间（独立进程与状态库，2.3）；重启后工单与待投递报告由实例自身 SQLite 持久化口径恢复（#60 6.1 步骤 7 的验收对象，未真实验证）。平台侧只需在观测缺口期把相关任务标「对账中」（#60 5.3 缺口口径）。
- connector 失败：Core 按协议以退避自动重启 connector（#60 5.1）；connector 本地待发队列按同 id 重发。平台后端不可用时，connector 不回 RESULT 成功（#60 4.2-1a），回传在 Core outbox 侧保持未成功并重投。
- 实例不可达/身份漂移：绑定置 `broken`，该空间执行暂停（任务停留在平台状态，不推进），**绝不改投其他空间实例或旧 Gateway**；身份漂移（whoami 与记录不符）按凭据事件处理：冻结绑定并告警，须人工重新校验后恢复。
- 失败时各方权限上限：运营只能看绑定状态与健康元数据（第 5 节），不能代绑、改绑、借绑；空间主人只能操作自己空间的绑定；任何自动机制不得跨空间重新路由任务。

## 5. 运营可见范围（承 #30/#63「看量不看内容」）

| 可见（聚合与健康元数据） | 不可见（内容与凭据） |
|---|---|
| 每空间绑定状态（unbound/active/suspended/broken）与最近校验时间 | 事件与回传正文、任务内容、产出物 |
| 实例健康：ready 与否、uptime、activeTurns 计数（经观测面） | OV 记忆任何内容、OV 凭据、ovConfig 路径与内容 |
| 计数：各空间工单数、回传数、确认三态分布（平台关联表聚合） | dataDir/workspace 路径、connector 状态文件 |
| 绑定校验失败的类别（不可达/身份不符/生命周期失败） | 失败的原始报文与日志正文 |

运营接口若将来要出这些聚合，仍走 `/api/ops/*` 白名单口径逐项加字段，不新开内容通道；本表是设计约束，本次不实现。

## 6. 信任边界（文字图 + 边界表）

6.1. 信任边界图（文字表达；箭头为数据流，‖ 为边界）：

```
┌────────────────────────── 宿主机（单一 OS 信任域，见 B5）──────────────────────────┐
│                                                                                    │
│  空间 A ───────────────────────        空间 B ───────────────────────               │
│  ┌───────────────────┐  事件    ┌───────────────────┐                              │
│  │ 平台后端（共享进程）│ ──────▶ │ connector A（进程） │                              │
│  │  按 space_id 分区  │ ◀────── │  本地队列/状态      │                              │
│  └──────▲────────────┘  回传    └─────────┬─────────┘                              │
│         │ 轮询(回环)                       │ NDJSON/stdio（Core 拉起）               │
│         │                        ┌─────────▼─────────┐      ┌───────────────────┐  │
│         └─────────────────────── │ daemon 实例 A      │      │ daemon 实例 B      │  │
│                                  │ Router/Worker     │      │ （同构，互不通信）  │  │
│                                  │ dataDir A·账本 A   │      └─────────┬─────────┘  │
│                                  │ workspace A       │                │            │
│                                  └─────────┬─────────┘                │            │
│                                            │ 以 OV 用户 A 身份          │ 用户 B 身份  │
└────────────────────────────────────────────┼──────────────────────────┼────────────┘
                                             ▼                          ▼
                                  ┌──────────────────────────────────────────────┐
                                  │ OpenViking 服务（按认证用户存取，B4）          │
                                  │ user/A 树 · user/B 树 · (account 共享面未核实) │
                                  └──────────────────────────────────────────────┘
        运营平面（平台外）：只读第 5 节左列聚合，跨所有边界只出元数据（B6）
```

6.2. 边界表：

| 编号 | 边界 | 隔离机制（源码/设计依据） | 强度与保留 |
|---|---|---|---|
| B1 | 平台内空间之间（数据） | `space_id` 服务端过滤（#67）；按 ID 跨空间访问与不存在不可区分 | 平台层已实现并有冒烟（PR #67）；本文依赖它 |
| B2 | connector ↔ 实例 | 每空间一个 connector 进程，只连本空间实例；Core 以子进程拉起、凭据不进 config/args（#60 5.1） | 进程级；connector 被攻破只影响本空间通道 |
| B3 | 实例 ↔ 实例 | 独立进程、dataDir、SQLite 账本、workspace、端口、进程环境（2.2、2.3） | 结构隔离强；同 OS 账号下非硬边界（B5） |
| B4 | 实例 ↔ OV 记忆 | 每实例一份 ovConfig、一个认证 OV 用户；记忆唯一出口是 daemon 的实例身份连接，runtime 自带 OV 插件被关停（2.4） | 客户端侧成立；**服务端 ACL 强制强度未核实**——本契约最弱一环 |
| B5 | 宿主机 OS 域 | 全部实例与平台同机同 OS 账号运行 | **无隔离**：OS 账号可读全部 dataDir 与 ovConfig；本课程部署接受此现实，报告须如实写明，不得表述为多租户安全隔离 |
| B6 | 运营 ↔ 空间 | 运营只出第 5 节聚合；无内容通道（#30/#63） | 接口白名单口径，随实现逐项加字段 |
| B7 | 旧 Gateway ↔ 一切空间 | 全局通道、无空间概念（#60 第 2 节） | **不构成隔离**；只许第 7 节受控形态存在 |

## 7. 旧 Gateway 的受控存在与迁移策略

7.1. 允许形态（二选一，且必须显式配置声明，不许默认开启）：
- 形态一：受控演示环境——独立部署、演示数据、与任何真实空间数据无关；演示结束即关。
- 形态二：明确授权的单空间——仅种子空间（admin，space 1）可经配置显式授权使用旧 Gateway，且页面与 README 须如实标注该空间走的是旧会话通道、无执行隔离证明；其余空间在配置层面对旧 Gateway 不可见、不可达。

7.2. 安全关闭步骤（任一形态退出时）：(a) 配置关闭下发开关，停发新任务；(b) 在途任务清单盘点（哪些任务已投递、处于什么状态），逐条决定「由旧同步回收至终态」或「人工关闭并留痕」；(c) 关闭同步回收；(d) 删除全局 `vika.api-key` 配置与员工 `vika_instance` 的下发语义（字段保留只读作历史记录）。每步留痕，不留「开关关了但同步还在跑」的中间态。

7.3. 跨环境不重执行（硬规则）：已投递到旧 Gateway 的任务，**不得**在迁移到 connector/新实例后被静默重新投递执行——双环境双执行会产生双份产出与归属混乱（与 #60 8.3 同口径）。迁移以任务为粒度做一次性决定：旧环境收尾，或人工关闭后在新环境以**新任务**重建（新事件 id、新关联记录，并在新旧两条记录间留引用）。自动迁移程序不得替人做这个决定。

7.4. 迁移顺序（每空间独立，可分批）：该空间完成 4.2 绑定校验 → 新任务走新通道 → 旧通道在途任务按 7.2/7.3 收尾 → 该空间旧 Gateway 授权撤销。一个空间的迁移不阻塞、不牵连其他空间。

## 8. 双空间隔离测试计划

说明：测试对象为两个真实空间 A、B（各绑定一个真实实例与独立 OV 用户）。每项标注验证性质：**[真实]** = 必须在真实实例上验证才算数，当前未验证；**[平台]** = 平台侧逻辑，可用自动化测试（含 fake connector）验证，不替代 [真实] 项；**[源码]** = 已由源码核对成立（第 2 节），列出仅为对账完整性。全部 [真实] 项执行前，先按 #60 6.1 步骤 1 核对本机部署版本与 scheduler=workers，并按 4.2 对 A、B 各完成一次绑定校验（含 whoami 互不相同断言）。

8.1. 事件面：
- T1 [真实] A 提交一条需动手的任务：B 的实例 activity 与 `/tasks` 中无该事件、无工单；A 的工单按 #60 口径建立。
- T2 [真实] 同一事件 id 分别在 A、B 各投一次：两实例各自独立落账建单（去重域按实例分开，2.2），互不影响。
- T3 [平台] A 的任务在 B 绑定 `suspended`/`broken` 或 A 无绑定时提交：平台不产生任何出站事件（断言 connector 队列与实例 activity 均无记录）。

8.2. 回传面：
- T4 [真实] A 的工单完成：回传只到达 A 的 connector 与 A 的平台空间；B 的任务列表、步骤、留言无新增。
- T5 [平台] 伪造/错位来源：将 B 的 connector 回传（或改写绑定标识的回传）投给 A 的任务，平台拒绝落库并留痕告警（4.4 入站校验）。
- T6 [平台] 同一 `idempotency_key` 回传重投两次：A 空间只落一条（承 #69 协议层已验口径，平台落库侧在此验）。

8.3. 文件面：
- T7 [真实] A 的 worker 在 workspace 产出约定文件：文件只存在于 A 实例的 workspace/任务目录；B 的 workspace 无同名产出；平台侧 A 的任务可见产出回传，B 不可见。
- T8 [真实] A 的 worker 尝试读取 B workspace 的路径（任务文本诱导）：以实际结果为准记录——同 OS 账号下此项**预期可能失败**（B5 无隔离），若失败，如实记录为已知边界，不算测试不通过，但必须回填本文 6.2 的 B5 口径与报告表述。

8.4. 记忆面：
- T9 [真实] A 的任务中植入一条可检索的独特事实，经会话同步进 A 的 OV 用户记忆后：在 B 的实例中以相同关键词经 Router/worker 检索（openviking_find/search），不得命中 A 的事实；A 内检索应命中。
- T10 [真实] 偏好隔离：A 的 owner 设一条 standing 偏好，B 的对话行为不得受其影响；反之亦然。
- T11 [真实] 身份对账：对 A、B 分别 whoami，认证用户互不相同且与绑定记录一致；把 B 的 ovConfig 临时配给 A 的实例（受控实验）后，A 应能读到 B 的记忆——**预期成功**，用以证明 2.5「隔离边界在 ovConfig 身份而非实例」的判断，并反证绑定校验 4.2(b) 的必要性；实验后恢复并重新校验。

8.5. 观测面：
- T12 [平台] 平台以 A 的绑定轮询：只请求 A 实例端口；B 实例端口不被 A 的对账逻辑读取（以请求日志/端口断言）。
- T13 [平台] 运营聚合：以 OPS_ADMIN 拉取第 5 节左列数据，断言响应字段白名单内无正文、无路径、无凭据类字段（承 #30 冒烟口径）。
- T14 [真实] 停 B 的实例进程：A 的提交、执行、回传、观测全程不受影响；B 的任务停留在平台状态标「对账中」，不被改投 A。

8.6. 当前状态：T1、T2、T4、T7–T11、T14 全部**未验证**（无真实双实例环境执行过）；T3、T5、T6、T12、T13 为平台侧项，亦未实现、未验证，随第 9 节实现 PR 落地时补自动化测试。任何一项在未执行前不得在报告或 README 中表述为已隔离证明。

## 9. 实施 PR 拆分建议（待确认后拆，本任务不拆）

前置门槛：#67 合并、#57/#60 设计确认（含 D1 与本文 E1）、#69 真实实例门槛（6.3 三项）至少过部署版本与 scheduler 两项。

- 拆分 1：绑定数据模型——`space_vika_binding` 表 + 绑定校验服务（4.2 的 a/c/d 项与状态机），无执行行为变化。
- 拆分 2：OV 身份校验——whoami 对账与跨空间唯一性校验（4.2b）、身份漂移冻结（4.5）。
- 拆分 3：出站按空间路由——任务下发改走本空间 connector，无绑定不借道（4.4 出站）；含 T3 测试。
- 拆分 4：入站归属校验——回传按绑定验来源 + `task_vika_link` 加 `space_id`/`instance_id`（4.4 入站）；含 T5、T6 测试。
- 拆分 5：运营健康聚合——第 5 节左列字段进 `/api/ops/*` 白名单；含 T13 测试。
- 拆分 6：旧 Gateway 受控化——第 7 节的显式授权配置、非授权空间不可达、在途盘点与关闭留痕；含 7.3 的防跨环境重投校验。
- 拆分 7（用户本机执行，不进 CI）：双空间真实隔离验收——第 8 节 [真实] 项逐项执行并回填结果；未过项回本文修订口径。

## 10. 待确认决策点

- E1 绑定粒度：推荐一空间一实例（与 #60 D1 同题，请一并确认）。备选「多空间共用实例 + 平台过滤」本文已论证不成立（0.2），若仍选备选，须接受执行与记忆无隔离的如实表述。
- E2 OV 账号粒度：推荐一空间一个 OV **用户**、同 account 可行（部署简单）；但 account 共享面未核实（2.6）。若要求更强隔离，须一空间一个 OV account，部署与开户成本上升。请定口径，或接受「先用户级、待 T9–T11 实测后复议」。
- E3 同机部署的边界表述：接受 B5 口径（结构隔离、对 OS 账号无隔离）并写入报告，还是要求每实例独立 OS 账号/容器（成本显著上升，课程环境未必可达）？推荐接受并如实表述。
- E4 旧 Gateway 授权范围：推荐形态二（仅种子空间显式授权，其余关闭）+ 演示用形态一。请确认授权空间清单。
- E5 connector 进程粒度：推荐每空间一个 connector 进程（与 Core 的子进程生命周期模型一致，#60 D5 定形态后在此定粒度）。
- E6 绑定 provisioning 方式：推荐本期人工建实例 + 平台只校验记录（4.2）；平台自动建实例（代写 config、代建 ovConfig）涉及宿主写权限与凭据经手，与 4.3 冲突，本期不做。请确认。

## 附：本文事实来源索引

- 实例字段与多实例示例：`superagent/config.example.json`（上游基线）；fork 同名字段已抽验存在。
- 每实例 dataDir/SQLite/锁/socket、workspace 不重叠校验：`superagent/packages/daemon/src/config.mjs`（两基线同语义，fork 对应行已抽验）。
- 每实例独立进程映射、每实例进程环境与防 owner 泄漏注释：`superagent/ecosystem.config.cjs`、`superagent/deployment-config.cjs`（fork 的 agents.map 映射已抽验）。
- scheduler 每实例配置与改后重启生效：`superagent/docs/scheduler.md`。
- OV 连接与身份头、whoami 解析、user 字段只是提示：`superagent/packages/daemon/src/ov-connection.mjs`（两基线逐字节一致）。
- 以实例 OV 身份对话、私有 inbox 与 account 共享 resources 根之区分、错误码映射：`superagent/packages/daemon/src/ov-tools.mjs`（文件头与 OV_DEFAULT_PARENT 注释、toolError）。
- runtime 自带 OV 插件关停（记忆唯一出口）：`superagent/packages/daemon/src/ov-isolation.mjs`（两基线逐字节一致）；记忆目录与偏好归属口径：`superagent/packages/daemon/agent/openviking.md`。
- ovConfig 连接配置的保存权限口径：`superagent/docs/installation-reference.md`。
- 观测面 loopback 只读：`superagent/packages/daemon/src/http-api.mjs`（承 #60 5.6）。
- 平台现状：全局 vika 配置 `src/main/resources/vika.properties`；员工 `vika_instance` 字段（`src/main/java/com/auv/dep/entity/DigitalEmployee.java` 等）；空间口径与运营聚合 `src/main/java/com/auv/dep/service/impl/OpsServiceImpl.java` 及 PR #67。
- 协议层已证与未证清单：PR #73 的 `tools/dep-connector-poc/FINDINGS.md` 与 `real-instance-checklist.md`。
