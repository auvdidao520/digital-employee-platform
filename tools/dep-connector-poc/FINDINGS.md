# PoC 取证结论（Issue #69 / 反馈 PR #60 Review 第 1 条）

> 基线：上游 `volcengine/OpenViking` 分支 `feat/vika`，commit
> `96c5e6c9e0efbb2f36176859b633126ce87dba22`，逐文件核对。
> 本文结论分两栏：**协议层已验证**（fake 回归 + 源码）与
> **真实实例未验证**（BLOCKED，见 real-instance-checklist.md）。
> fake 回归通过不等于真实联调通过，任何地方不得这样表述。

## 1. 结论（先行）

1a. **event ID → inboundSeq 的直接配对记录，在 connector 可达的任何
公开面上都不存在。** 没有任何一条公开记录同时携带 event id 与 seq：
`connector.event_received` 有 seq 无 event id；`message.duplicate`
两者都没有。Review 第 1 条的质疑成立，原设计 5.3 把 duplicate 当
确认信号的口径必须废弃（PoC 已按此实现）。

1b. **可用的是一条推断链，不是直证。** 非 chat 事件的 activity
`sourceRef` 是确定性可算的（见 2c），connector 可在同 sourceRef
的待确认事件**候选唯一**时把自己发出的事件绑定到某个 seq，再经
同 seq 的 `task.created` 得到工单号。多个待确认事件并存时顺序
不能证明对应关系，**不绑定、歧义保持未确认**（PR #73 CR 修订，
原「按到达顺序绑定」口径已废弃）。绑定本质是推断，PoC 的状态
措辞固定为三档，不得升级表述：`unconfirmed`（尚未确认）/
`received-inferred`（已收到，绑定为推断）/`created-observed`（已建工单）。

1c. **协议层闭环已验证**：dep connector 按 0.2 真实契约完成
spec/check/start/action/pause/stop 生命周期、确定性事件 id、
回传完整正文先落盘后 RESULT、同 idempotency_key 重试不重复
落库（同键不同 payload 报错）、落盘失败内存回滚、队列并发不丢
事件、状态文件损坏 fail closed、重启后状态与游标恢复、activity
轮询单飞/超时/缺口/epoch 处理。fake 回归 13 个场景 91 项检查
全过（samples/）。

1d. **真实实例的一切运行行为均未验证**：Router 是否建单、worker
是否执行、报告如何回传、activity 实际字段与本取证的源码结论是否
一致，全部 BLOCKED 于用户本机部署，清单在 real-instance-checklist.md。

## 2. event ID → inboundSeq 取证（逐项源码证据）

2a. 事件入账记录（`packages/daemon/src/store.mjs` 的 ingest）：
插入成功时以 `recordActivity` 记 `connector.event_received`（非 chat）
或 `message.received`（chat），字段含 `eventKey: inbound:<seq>:received`、
`inboundSeq: row.seq`，但 **metadata 只有 {chatType, messageType,
source, eventKind, filterReason, latencyMs}，不含 event id**。

2b. 公开形态（`store.mjs` 的 `rowToPublicActivity`，HTTP 面原样返回）：
`{id, kind, category, severity, priority, title, summary,
conversationRef, sourceRef, sourceType, sourceName, turnId, inboundSeq,
outboxId, status, metadata, createdAtMs}`。metadata 经
`PUBLIC_METADATA_KEYS` 白名单过滤。

2c. sourceRef 可算性（`store.mjs` 的 `resolveActivitySource` +
`logger.mjs` 的 `opaqueRef`）：无 chat 的入账行取
`opaqueRef(JSON.stringify([connector_instance, subject_type,
subject_id]))`，opaqueRef = sha256 hex 前 12 位。instance 与 subject
由 connector 自己选定，故期望值可本地算出（correlate.mjs 的
`expectedSourceRef`，fake 回归 S9 已验证匹配逻辑）。

2d. 工单建立记录（`packages/daemon/src/tasks.mjs`）：
`task.created` 以 `inboundSeq: origin.seq` 记录，metadata 为
`{task: <工单号>}` —— 但 **`task` 不在公开白名单内，HTTP 面会被
过滤掉**；工单号只能从 summary 首段（`"t<N> 标题"`）取得，是文本
约定而非结构化字段（correlate.mjs 的 `taskIdFromSummary` 按此实现，
取不到时返回 null 并保持未绑定工单号）。

2e. 重复事件记录（`packages/daemon/src/harness.mjs`）：
`message.duplicate` 的 metadata 只有 `{reason: 'deduplicated'}`，
另有 conversationKey（公开形态里是不透明 conversationRef），
**没有 inboundSeq（为 null）、没有 event id**。结论：任意一条
duplicate 都不能归属到具体事件，不能作为特定任务的接收确认；
PoC 只把它记为 note（S5/S9 已验证此口径）。

2f. 直连配对只存在于 daemon 内部，connector 不可达：
- `connector_events` 账本表（`store.mjs` 建表）同行存有 seq、
  event_id、connector_instance —— 但没有任何 HTTP 端点暴露它；
- cognition journal 的 inbound 记录带 `inboundSeq` 与
  `metadata.event`（完整信封，含 id）、`dedupeKey: event:<identity>`
  —— 那是会话恢复用的内部日志，http-api 不提供；
- runtime 输入行标签带 `event=<eventId>` —— 那是给模型看的文本，
  不是平台可编程读取的接口；
- `/tasks` 详情卡（`tasks.mjs` 的 card(detail)，owner 私聊命令面）
  渲染每工单/每 round 的 `origin: event=<origin_event>` —— 能配对
  「工单 ↔ origin 事件 id」，仍配不到 seq，且不是 HTTP 接口；
  可作为真实联调时的人工核对手段（已列入清单）。

2g. 游标与缺口（`store.mjs` 的 `listActivities` + `http-api.mjs`）：
`after=<activityId>` 为直播尾（oldest-first 取行、不跳行），单页
limit ≤ 100，`hasNewer` 指示续读；`before` + `nextCursor` 向旧翻页；
`epoch` 是 cognition 会话纪元，纪元不符时窗口为空 —— 轮询方必须
持久化游标并在纪元变化时重置。connector 已实现（S13 验证）：游标
与 epoch 持久化、epoch 变化重置游标从头观测、单飞不重叠请求、
单请求超时、hasNewer 同轮续页；返回首条 id 大于游标+1 时记
`activity-gap` note 并从实际位置继续，缺口内的确认不可恢复、
不假装观测完整。activity 的保留/清理策略在所读 daemon 源码中
**未发现**（未核实），平台侧须及时转存，不得依赖 daemon 长期留存。

2h. 缺失时的 PoC 标记法（实现已落地）：
事件记录字段 `confirmation` 三档如 1b；绑定方式记
`binding: 'inferred-by-sourceref-unique'`（候选唯一才绑定）；同
sourceRef 多个待确认事件并存时记 note `binding-ambiguous-peers`
且**不做绑定**，候选全部保持未确认；duplicate 只记 note
`duplicate-unattributable`；received 无匹配时记 `received-unmatched`；
task.created 的 seq 未绑定时记 `created-unbound`。任何一档都不写
「已确认送达/exactly-once」。

## 3. 可用关联键与不可靠字段（反馈 #60 Review）

| 键 | 来源 | 可靠性 |
|---|---|---|
| 事件 id `(instance, id)` | connector 确定性生成（`dep-task-<任务ID>-a<尝试>` / `-q<序号>`） | 可靠：Core 按此去重，重发安全 |
| `reply_route.input.message_id`（`<任务ID>:a<尝试>`） | connector 自定，Core 回传时原样带回 | 可靠：回传关联的主键 |
| `idempotency_key` | Core outbox 按（决策事件、目标、规范化 payload）派生 | 可靠：接收去重键；派生规则在 Core 内部，connector 只持有值 |
| `subject {type: platform_task, id: 任务ID}` | connector 设定 | 可靠：同任务全部事件共用，freshness fence 作用域 |
| inboundSeq | activity 公开字段 | 可用但绑定为推断：经 sourceRef 匹配且候选唯一时绑定（2b/2c），多候选歧义不绑定，非直证 |
| 工单号 `t<N>` | task.created 的 summary 首段；/tasks 人工核对 | 可用：文本约定，无结构化字段（2d） |
| round | task.round_handed_back / reopened 等 activity 与 /tasks | 真实联调未验证：PoC 未观测到公开结构化 round 字段 |
| event id ↔ seq 直连 | connector_events 表 / cognition journal | **不可得**：daemon 内部，无公开接口（2f） |
| duplicate 归属 | message.duplicate | **不可得**：无 id 无 seq（2e） |
| 回传正文分类（普通回复/提问/中间进展/最终成果） | action payload | **不可靠**：无结构化区分字段，PoC 一律记 unclassified，不做文本猜测（对应 Review 第 2 条，分类须等真实 payload 证据） |
| worker 身份 | — | **不可得**：原生 worker 不具名（设计 D4 口径） |

## 4. 协议层已验证（fake 回归，samples/ 有结构化日志）

- S1 生命周期与 manifest（name=dep、0.2、events+actions、
  message.reply/send 声明 markdown 且 idempotent: true）。
- S2 普通任务事件信封（id/subject/reply_route 形状）与回传落盘、
  先持久化后 RESULT；回传记录含完整正文与 sha256（S11 另以
  4000+ 字符正文验证非截断预览）。
- S3 追问：提问经回传通道到达；答复以新事件 id、同 subject 发出
  （同 round 续跑与否是 Core/Router 的行为，协议层只能把关联信号
  给足 —— 真实续跑未验证）。
- S4 中间报告与最终成果以不同 idempotency_key 各自落记录、互不
  覆盖、均不自分类。
- S5 同号重复 EVENT：同信封同 id 重发，fake 账本只记一条 seq；
  duplicate 不推进确认（2e 口径）。
- S6 回传重试：同 idempotency_key 重投返回同一 message_id，
  只落一条记录（attempts=2）。
- S7 重启恢复：已发事件不重发、停机期间入队事件重启后发出、
  已落回传的去重跨重启有效。**注意边界**：S7 只证明 connector
  本地状态文件（平台侧账本）的重启连续性，**不证明**真实 daemon
  的工单与待投递报告在重启后不丢 —— 后者在第 5 节 BLOCKED
  清单中，未验证。
- S8 pause：停 intake、动作仍可用；stop 干净退出。
- S9 关联口径纯函数四例（完整链 / 只有 duplicate / 同 subject
  两事件并存时歧义不绑定、两者保持未确认 / 异 sourceRef 不绑定）。
- S10 健壮性：垃圾行不崩溃、未知 action/操作返回 RESULT ok=false、
  stdout 全程只有协议帧。
- S11 回传耐久：完整正文（4000+ 字符）逐字落盘且 sha 相符；
  同 idempotency_key 不同 payload 返回冲突错误、原记录不被覆盖；
  故障注入（落盘路径不可用）时 RESULT 失败、磁盘无记录，故障
  清除后同键重试走完整落库且只落一条（attempts=1，证明内存
  写入已回滚、未误走已存在分支）。
- S12 队列与状态安全：12 个不同任务与 4 个同 id 提交并发进行，
  事件零丢失、同 id 只发一次；损坏的队列文件被隔离为 .invalid
  且不阻塞后续事件；state.json 损坏（非法 JSON 与形状错误两
  例）时 connector 以退出码 2 拒绝启动，旧账文件逐字未动。
- S13 activity 轮询（本地 HTTP fake 观测面）：唯一候选经轮询
  绑定、缺口记 note、超时后 connector 存活且恢复后续推
  created-observed、epoch 变化重置游标重观测、高超时下慢响应
  轮询单飞不重叠。注意：这是对 connector 轮询逻辑的协议层
  验证，观测面本身是 fake，真实 feed 字段一致性仍属第 5 节
  BLOCKED。

## 5. 真实实例未验证（BLOCKED，摘要）

部署版本与基线差异、scheduler=workers、Router 建单与 worker 执行、
原生报告回传的真实 payload 形状（含能否区分提问/进展/最终成果）、
追问同 round 续跑、重复事件在真实 daemon 的 activity 实际形态、
重启后工单与待投递报告不丢、activity 实际字段与 2 节源码结论的
一致性、/tasks origin event= 人工核对。逐项清单与可直接执行的
脚本在 real-instance-checklist.md。
