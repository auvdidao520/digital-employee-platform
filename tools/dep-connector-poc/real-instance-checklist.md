# 真实联调清单（BLOCKED — 须在用户本机执行）

> 状态：**未执行**。沙箱无用户本机 Vika 的部署权限，本清单交付
> 可直接执行的脚本与待验证项；fake 协议回归（test/run-regression.mjs）
> 只证明协议层，**不得**以其代替本清单的真实验收。
> 基线：上游 `feat/vika@96c5e6c9`。执行后把每项结果与证据回填
> Issue #69，并反馈 PR #60（D2 事件形态、D5 connector id 定案依据）。

## 0. 前置记录（先填表，后动手）

- [ ] 本机 OVSA 安装来源与版本/commit（与基线 96c5e6c9 的关系：
      同一 commit / 是其祖先发布 0.5.x-preview / 其他并注明）
- [ ] 实例 `config.json` 中 `agents[].scheduler` 的值（须为
      `workers`；runtime 须属 Pi/Codex/TraeX/Claude Code，否则无
      工单机制，先改配置重启实例再继续——只改本机配置，不改代码）
- [ ] daemon 观测面端口（以本机配置/启动日志为准，不猜）

## 1. 注册 dep connector

在本机实例 `config.json` 中加入（command 为绝对路径，指向本目录
的 connector.mjs；node 须在 PATH 或写 node 绝对路径 + args）：

```json
{
  "connectors": ["dep"],
  "externalConnectors": [
    {
      "id": "dep",
      "command": "/usr/bin/node",
      "args": ["/绝对路径/tools/dep-connector-poc/connector.mjs"],
      "prompt": "/绝对路径/tools/dep-connector-poc/connector-prompt.md"
    }
  ]
}
```

（`connectors` 数组保留原有 IM 项，只追加 `"dep"`；channel 不改，
dep 不作主通道。）重启实例后：

- [ ] daemon 日志/activity 显示 dep 通过 spec/check/start，无反复重启
- [ ] connector stderr 日志（状态目录 dep-state 同级日志或实例日志）
      无协议错误

## 2. 无害任务闭环（核心证据链）

先开观测采集（同机终端保持运行）：

```bash
node scripts/poll-activity.mjs --base http://127.0.0.1:<端口> \
  --out evidence/activity.jsonl
```

投递一个必须动手、结果可核对的无害任务：

```bash
node submit.mjs --state <状态目录> --task POC1 --attempt 1 \
  --title "在任务目录写 hello.txt" \
  --text "请在你的任务目录新建 hello.txt，内容写一行：dep poc ok，并报告文件路径。"
```

逐项记录（每项附 activity 片段或工单号，敏感信息脱敏）：

- [ ] `connector.event_received` 出现，记其 inboundSeq 与 sourceRef；
      用 correlate 的 expectedSourceRef 本地验算是否一致
- [ ] `task.created` 出现且 inboundSeq 与上一项一致，记工单号
      （summary 首段 `t<N>`）
- [ ] 工单 queued → running（activity 的 task.* 序列）
- [ ] worker 实际产出 hello.txt（到任务目录核对文件与内容）
- [ ] 原生报告产生（task.reported），Router 经 reply_route 回传：
      connector 状态文件 state.json 的 deliveries 出现记录，核对其
      messageId 是否为 `POC1:a1`、idempotency_key 是否存在、正文
      是否为 worker 草稿原文
- [ ] 在 owner 私聊用 `/tasks t<N>` 核对详情卡的
      `origin: event=dep-task-POC1-a1`（工单 ↔ 事件 id 人工配对证据）

## 3. 追问与同 round 续跑

- [ ] 投递必然需要澄清的任务（如「把上次那个文件改一下」，不给路径）
- [ ] worker 提问经回传到达 connector（工单 waiting），记提问正文
      与其回传的 message_id / idempotency_key —— **特别记录 payload
      是否有任何能区分「这是提问而非最终成果」的结构化字段**
      （反馈 Review 第 2 条）
- [ ] 用 submit.mjs --followup 1 发答复事件，核对：答复被 route 进
      同一工单、同 round 续跑并最终 done；若被建成新工单或无人
      处理，如实记录现象（D2 定案依据）

## 4. 中间报告与最终成果的 payload 对照

- [ ] 找一个会产生中间进展报告的较长任务，收集全部回传 payload，
      逐条对照：普通回复 / 提问 / 中间进展 / 最终成果在真实
      payload 中到底靠什么区分（字段？还是只有正文？）
- [ ] 结论回填 FINDINGS 第 3 节表格的「回传正文分类」一行

## 5. 重复事件与回传重试

- [ ] 把第 2 步的事件以完全相同的 (instance, id) 重发一次
      （submit 同参数再运行不会重复入队；直接把 state.json 中该
      事件记录的 emittedAt 清空或用 DEP_REEMIT_MS 触发重发）
- [ ] activity 出现 message.duplicate 或工单侧无变化；**记录
      duplicate 的实际字段**，验证 FINDINGS 2e（无 seq 无 event id）
- [ ] 不产生第二个工单、结果不重复回传
- [ ] （可选）模拟回传 UNCERTAIN：观察 Core 是否以同
      idempotency_key 重试 action，connector 是否返回同一
      message_id 且只落一条记录

## 6. 重启恢复

- [ ] 在工单 running 或 waiting 时重启 daemon
- [ ] 工单与待投递报告不丢；报告可重试投递（口径：可重试的交付，
      不是「至多一次」的断言）
- [ ] connector 被 Core 自动拉起（退避重启），状态文件游标连续，
      activity 轮询游标不回退、不漏行（epoch 变化时按 FINDINGS 2g
      重置游标并记录）

## 7. 观测面对账

- [ ] 全程 activity 的 task.* 序列与工单实际状态一致
- [ ] turn_completed 带 usage（token 键名以实际返回为准并记录）
- [ ] 记录 activity 单页上限、after 游标行为、长时间运行后旧
      activity 是否仍可读（保留策略实测，补 FINDINGS 2g 的未核实项）

## 8. 收尾

- [ ] 证据（activity 片段、工单号、deliveries 记录、hello.txt 路径）
      脱敏后回填 Issue #69
- [ ] 第 3/4 步结论反馈 PR #60：D2 事件形态定案、回传分类口径
- [ ] 从 config.json 移除 dep 注册并重启实例（PoC 可丢弃，不留
      常驻进程），或注明保留原因
