# dep-connector-poc — External Connector 0.2 原生工单闭环 PoC

Issue #69 的独立、可丢弃 PoC：验证平台以 External Connector 0.2
接入 SuperAgent 原生 Router–Worker 工单机制的协议闭环。
**不改 SSM 业务代码与状态机，不修改 Vika Core，不迁移生产数据。**

先读结论：[FINDINGS.md](FINDINGS.md)（含 event ID → inboundSeq
取证，反馈 PR #60 Review 第 1 条）。真实实例联调**尚未执行**，
状态 BLOCKED，清单在 [real-instance-checklist.md](real-instance-checklist.md)；
fake 回归通过不等于真实联调通过。

## 文件

| 文件 | 作用 |
|---|---|
| `connector.mjs` | dep connector 本体：协议 0.2 生命周期、事件发出与同 id 重发、回传完整正文落盘与去重、状态 fail closed、可选 activity 观测确认 |
| `submit.mjs` | 模拟平台后端投递任务事件（确定性 id，一事件一文件原子入队，重复运行不产生第二个事件） |
| `correlate.mjs` | activity 观测关联纯函数（sourceRef 候选唯一才绑定、歧义保持未确认，三档确认口径） |
| `connector-prompt.md` | 注册到实例时给 Router 的 dep 专属路由规则 |
| `test/fake-daemon.mjs` | 本地 fake Core：只模拟协议对端行为，不是 SuperAgent |
| `test/run-regression.mjs` | fake 协议回归（13 场景），`--write-samples` 刷新 samples/ |
| `samples/` | 各场景的结构化日志样例（合成内容，无真实数据） |
| `scripts/poll-activity.mjs` | 真实联调时的 activity 只读采集（游标持久化） |
| `FINDINGS.md` | 取证结论：已验证 / 未验证分栏、可用关联键与不可靠字段 |
| `real-instance-checklist.md` | 真实联调脚本与待验证清单（BLOCKED） |

## 快速开始（协议层，沙箱可跑）

```bash
node test/run-regression.mjs            # 跑 fake 协议回归
node test/run-regression.mjs --write-samples
```

手工体验（两个终端）：

```bash
# 终端 1：以 fake Core 的 env 形状启动 connector
PERSONAL_AGENT_CONNECTOR_CONFIG='{"channel":"dep","instance":"dep","dataDir":"/tmp/dep-demo"}' \
  node connector.mjs   # 之后从 stdin 喂 REQUEST 行，stdout 只出协议帧

# 终端 2：投递一个任务事件（connector 运行后会发出）
node submit.mjs --state /tmp/dep-demo/dep-state --task 102 --attempt 1 \
  --title "给登录页加记住我" --text "任务全文……"
```

## 配置（connector 环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PERSONAL_AGENT_CONNECTOR_CONFIG` | — | Core 注入；external connector 的 id 在 `instance` 字段 |
| `DEP_STATE_DIR` | `<dataDir>/dep-state` 或 `./.dep-state` | 状态目录（state.json / queue/ 一事件一文件） |
| `DEP_POLL_MS` | 200 | 待发队列轮询间隔 |
| `DEP_REEMIT_MS` | 10000 | 未确认事件同 id 重发间隔（至少一次投递；Core 去重），0 关闭 |
| `DEP_ACTIVITY_URL` | 空 | 设置后轮询 `/api/activity` 做观测确认（口径见 correlate.mjs） |
| `DEP_ACTIVITY_TIMEOUT_MS` | 5000 | activity 单次请求超时；轮询单飞不重叠，epoch 变化重置游标，缺口记 note |

状态文件 `state.json` 字段：`events`（信封 + confirmation 三档 +
inboundSeq + taskId + binding）、`deliveries`（按 idempotency_key
索引的回传记录，含完整正文 body 与 bodySha256，classification
一律 unclassified）、`boundSeqs`、`notes`（关联过程中的口径记录）、
`activityCursor`、`activityEpoch`、`observationHistory`。纪元变化时保留旧关联历史、冻结已发事件为 `reconciliation-required`，不复用旧 seq 或自动跨纪元重投。遗留 `queue.json.processing-*` 在下一轮恢复，状态提交后才删除。文件 rename 的保障限进程重启级原子替换，不宣称断电耐久。state.json 损坏时 connector
fail closed 拒绝启动，不覆盖旧账（S12 验证）。

## 在真实实例上运行

按 real-instance-checklist.md 第 1 节把 dep 注册进本机实例
`config.json` 的 `externalConnectors` 并重启实例；connector 由
Core 拉起为子进程，本目录不需要常驻服务。状态目录默认落在实例
dataDir 下的 `dep-state`。

## 边界（与设计文档一致）

- 协议无入站 ACK：确认 = 观测确认（activity），不是 exactly-once。
- 是否建单是 Router 的模型决策：connector 侧只能把任务形态与
  prompt 规则给足，不能协议级保证建单。
- 回传正文无法按协议字段区分普通回复/提问/中间进展/最终成果：
  本 PoC 全部记 unclassified，等真实 payload 证据（清单第 4 节）。
- 旧 Gateway（vikingbot chat）回退通道不在本 PoC 范围内，未启用。

## 两容器部署

- 同一网络命名空间默认继续监听 `127.0.0.1`。平台与 Vika 各自独立时，在不发布端口的私有容器网络上为桥接显式设置 `DEP_BRIDGE_LISTEN_HOST` 为桥接容器在该网络上的具体地址（通配地址 `0.0.0.0` 会被拒绝），由平台使用服务名和配置端口连接。订阅或调用的凭据由部署环境提供，不放入镜像、日志或仓库。
- 镜像应包含整个 Connector 运行目录（包括 `submit.mjs`），不要手选部分文件。桥接启动会检查提交脚本，缺件时不应对平台报告就绪。
- 原版会话显示与原始工单和运行实例一致的已完成原生回报。显示回报不等于确认了聊天投递；人工核对的回执、快照和任务交付状态保持原有规则。
