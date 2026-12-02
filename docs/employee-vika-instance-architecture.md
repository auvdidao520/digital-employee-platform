# 数字员工独立 Vika 实例与数字领导跨实例协作

> Issue #88；设计版本 2026-12-02。用户已明确确认「每个数字员工都是一个 Vika 实例」。其余接口与部署细节为本设计建议，非实机验证结论。本文在映射粒度上取代 #60 D1、#77 E1；安全和可靠性交付门槛不降低。

## 1. 目标与非目标
- 空间是所有权及授权边界，不再是唯一运行实例边界。每位可执行数字员工独享一个真实 SuperAgent daemon/Router 与其 Workers、状态库、工作目录、记忆身份；一个实例不能同时绑定多位员工。未绑定员工只允许作为待配置档案，不得显示可真实执行。
- 数字领导首选使用同空间独立 Vika 实例（不占员工名额），负责理解目标、分解业务工单、选择员工和汇总结果；每位员工的 Router 独立负责本实例的工单、round、Worker 槽位及执行。该领导形态是推荐设计，非用户额外明确指定的产品决策。
- 平台是业务记录、授权、可用性判断、跨实例传输、执行证据与评估的权威，不实现第二套 LLM Router、原生 Worker 调度器、记忆检索器或直接写原生 SQLite。平台仅验证领导的分派请求和约束，不替 Vika 选择具体 Worker。
- 不将 Gateway 的 user_id、session_id、runtime 名称、Worker 槽位等同于实例或员工；不改 Vika Core。

## 2. 拓扑与协作流

    空间 OWNER
        │ 网页业务请求 / 明确的普通会话
        ▼
    SSM 业务任务账本 + 持久化分派入口
        │ 同空间领导绑定 L（独立实例，推荐）
        ▼
    Vika L Router ── 经受控平台能力提交分派计划 ──► SSM 分派/Outbox
                                                   │
                           ┌───────────────────────┴──────────────────────┐
                           ▼                                              ▼
                      Vika E1 Router                                 Vika E2 Router
                          Workers                                        Workers
                      OV identity E1                                 OV identity E2
                           │                                              │
                           └────各自 Connector 认证回传与观测───────────────┘
                                                   ▼
                         SSM 证据归集 → 领导汇总 → 人工验收 → DeepEval / QLExpress

1. 创建父业务任务；领导通过经验证的实例绑定接收输入，普通闲聊不强制建单。网页手动指派可走同一受控入口，不再走旧 Java Router。
2. 领导读取本空间最小员工能力目录（员工 ID、技能摘要、业务可用性）；提交有明确范围、依赖和验收条件的分派。平台检查父任务归属、领导授权、员工归属、状态、预算和幂等键，在同一事务保存分派及 outbox。
3. 每条分派固定目标员工与绑定代际，出站只进该实例 Connector；实例原生 Router 建工单并调 Worker。E1 的多个 Worker 工单仍归 E1，不按原生 tN 猜员工。
4. 逐个回收执行观测与 durable 回传；证据不足保持未确认。独立分派完成并经规则/人工确认后，由平台把必要结果交给领导汇总，不把 E1 的私有记忆直接提供 E2。
5. 父任务仅在必要分派全部满足依赖和交付条件、领导汇总有证据后进入业务审核；部分失败、等待补充、部分交付显式显示。确认后的晚到证据进入复核，不覆写已验收记录。
6. 防递归：员工角色默认不能调用跨员工分派能力；领导计划有最大分派数、层深、预算和循环依赖检测。员工间通信先由平台传递业务必要内容，禁止跨实例任意调用；是否支持直接 A2A 另行验证，不是本期前提。

## 3. 领导工具契约（平台自有接口草案，不是现有 Vika API）
- list_employees(parent_task_id)：认证领导绑定推导 space_id；仅返回本空间可分派员工的最小目录；不返回记忆、运行凭据或宿主路径。
- assign_employee(parent_task_id, employee_id, request_key, brief, acceptance, depends_on[])：幂等键作用域为领导绑定代际+父任务；同键同内容返回原分派，同键异内容拒绝；原子建立 outbox，响应仅代表登记，不代表 Vika 已建工单。
- get_assignments(parent_task_id)：只读已授权父任务的分派状态与证据摘要。请求结果必须为结构化业务状态，不以模型自由文本作为授权凭证。
- 工具如何挂载到领导 Vika 的 runtime、调用身份如何传递，须依据实际部署版本可用的扩展工具/Skill 接口验证；普通 prompt 约束不是权限边界。如果现版没有可靠调用面，先保留网页手动指派与受控 adapter PoC，不编造 task API，不修改 Core。
- 权限：服务端从认证会话/绑定凭据获取身份，忽略请求中的 space_id/leader_id；员工 ID 必须属于该空间；对工具调用做参数、范围、预算及重放校验，记录操作者和审计。

## 4. 数据契约（设计草案）
| 记录 | 关键字段及约束 |
|---|---|
| digital_employee | id, space_id, role/skills, business_enabled, archived；档案不代表实例 ready |
| vika_instance_binding | binding_id, space_id, role LEADER/EMPLOYEE, employee_id（领导为空）, generation, trusted host/service/instance key, OV identity proof ref, state；每员工至多一个 active，领导至多一个 active；同一真实 runtime 不能跨员工/空间 active 双绑 |
| business_assignment | id, space_id, parent_task_id, employee_id, binding_id, generation, leader_request_key, dependency/acceptance, execution_state；固定执行归属，转交创建新分派/尝试，不覆盖旧行 |
| assignment_attempt / outbox | attempt_id, assignment_id, event_id, payload_hash, destination generation, retry/claim state；持久化后投递，同尝试重试复用事件 ID |
| task_vika_link / receipt | assignment/attempt、绑定及代际、event、native task/round、message、idempotency key、正文哈希、分类/确认及证据引用；追加历史，按绑定域去重 |
| evaluation | assignment_id, employee_id, binding/generation, evidence refs, metric/rule/model version, score/status；未评估不是 0 分 |

- 一空间多个 active 绑定；独立 account 优先按实例独占 (service_key, ov_account)，认证 user 另验；同 account 受控演示不能进入正式独立身份承诺。旧唯一 space_id active 约束替换为角色/员工粒度，并保留真实实例和 account 冲突约束。绑定历史保留，禁止重用旧代际。
- 所有读写与 JOIN 强制 space_id 一致，入站从每绑定独立认证凭据确定目标；同时校验 event/attempt/round/receipt 关联，不能只凭原生 t1 或短编号。任何缺失/歧义失败关闭。
- #87 的 native_vika_order 一任务一行及单一 bridge 配置仅作演示；生产以分派和绑定域建模。旧关联只读保存，禁止自动补造 employee_id 或复用已有事件。

## 5. 生命周期、记忆与运行配置
| 阶段 | 平台行为 |
|---|---|
| 创建档案 | 待绑定，不自动宣称运行 |
| 绑定/校验 | 宿主人工准备实例；验证独立真实路径、端口、进程、版本、scheduler=workers、OV 权威身份、短期签名/nonce、代际和独立 Connector 通道 |
| 激活 | 绑定校验/唯一性事务通过且业务启用；健康信息新鲜才接新分派 |
| 暂停/不可达 | 禁止新投递，既有任务保持目标并对账；区分业务暂停与真实进程停止 |
| 替换/重建 | 新代际、新证明；旧任务不得投往新代际，旧回传按历史绑定核对而非覆盖新尝试 |
| 归档 | 进行中分派和启用定时指派守卫；保留实例/执行/绩效历史；物理停止或释放由宿主授权操作 |

- 课程先人工 provisioning、平台绑定与校验；真正启动/停止/自动创建实例要独立宿主控制服务和权限契约，未验证现有接口前不开放。平台不保管 OV API key 或模型 runtime 登录态，也不执行用户自填 shell 命令。
- 独立实例需要独立 dataDir、工作目录、锁/端口、状态与 Connector 凭据；每个领导/员工使用独立 OV 身份。共享空间知识由平台显式授权传递业务资料，不直接共享个人长期记忆或凭据。
- 同 OS 账号仅结构隔离；正式多用户环境需进程/容器权限、真实路径、网络与服务端 ACL 实测（#70）。单实例健康、token 或标记文件不等于强身份认证。实例总数增加时先记录实际资源/启动成本，不假定每员工仅一个进程或无限容量。
- 平台员工技能是可选业务目录；真实 Skills/runtime 参数来自受支持的实例配置与经验证的读取/生效证据。未经证明的编辑标注为期望配置，不能说已下发。

## 6. 状态、证据与绩效
- 沿用 #60 D3 原生状态语义，业务分派与原生工单、交付核对、人工验收、评估各自状态机；领导分派只是登记，不是派工确认；done/draft 不是可靠成果；未分类回传与缺证据保持待核对。
- #87 的人工选择持久化回传只是一时点的演示核对，不证明 Router 不会再建单；必须保留证据快照/审计，补 late task/回传测试后才正式启用。
- 员工绩效归实际分派绑定的数字员工（不是单个无名 Worker），领导协调效果单列，不将各员工重复计入总成本；转交和重试按实际尝试保留证据，禁止事后重绑改变历史。DeepEval 仅吃实际证据，QLExpress 负责已定义业务结算；遥测缺失不填假值，不静默生成综合分。
- 失败不自动改投别的员工或旧 Gateway；如果用户明确授权重试/转交，须先关闭或核对旧尝试并新增记录。回退只影响新任务，不重执行在途任务。

## 7. 实施顺序与验收
| 阶段 | 独立交付 | 验收条件 |
|---|---|---|
| A | #67/#81 合并收口；实例绑定与归档契约 | 双 OWNER 越权拒绝，重复绑定/代际冲突拒绝，旧库保守迁移 |
| B | 每实例认证通道、持久化分派 Outbox 与关联 | fake 双员工相同原生 ID 不串，响应丢失幂等、实例不可达不改投 |
| C | 真实双实例 Connector 验证（扩展 #69/#70） | 同空间 E1/E2 分别执行，同事件域去重；独立 OV 身份与 ACL；停止 E2 不影响 E1；重建代际与迟到回传 |
| D | 数字领导受控工具与多员工任务汇总 | 验证真实工具接线；跨空间/员工角色越权拒绝，依赖与预算，部分失败不假完成 |
| E | 岗位级真实评估与生命周期 UI | #74 真实裁判/规则版本，员工独立绩效证据；部署状态与业务状态区分 |

#87 是单实例受控接入基础，先保留，不自动合并/扩张。#69 原有完整关联/回传分类/版本门槛继续有效；#70 扩展到同空间跨实例与跨空间 ACL 两组。真实测试由用户本机执行，当前设计没有运行验证。#38/#39/#40 按分派尝试与关联历史重评；#41 仅旧 Java Router 实际退出后关闭；#42 配置生效需证据；#43 与 #74 归实例执行证据。

## 8. 决策与未定项
- 已明确：员工独立真实 Vika 实例，替代 D1/E1。D4 绩效归属从意向岗位升级为实际员工绑定；E2/E5 粒度对应实例；既有隔离标准及 E6 人工 provisioning 保持。
- 推荐而非额外确认：领导独立 Vika；先以平台受控工具和分派账本实现跨实例协作；实例内调度全部由 Vika 管。
- 待验证：#87 报告的 feat/vika@d871876 与 #60 两份源码基线的兼容性；真实领导工具扩展接口、event/round 回传语义、账号权威证明和宿主安全；自动生命周期管理是否需要后续独立能力。未验证不得标注已完成。
