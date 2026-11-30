# DEP DeepEval 评估服务（Issue #74 第一阶段）

独立的 Python 评估服务：把 DeepEval 的官方指标包装成一个轻量 HTTP API，供 SSM/Java 侧调用。本阶段只做**独立服务与 PoC**：不改 SSM 业务代码、不接绩效结算、不落库。服务无状态，评估失败或被阻断不会污染调用方的任务状态与历史绩效。

## 固定版本与官方依据

| 项 | 值 |
|---|---|
| DeepEval | **4.3.6**（`requirements.txt` 精确锁定；完整传递依赖冻结见 `requirements-freeze.txt`） |
| Python | 3.12（DeepEval 4.3.6 要求 ≥3.9） |
| Web 框架 | FastAPI 0.165.0 + Uvicorn 0.55.0 |
| 官方仓库 | https://github.com/confident-ai/deepeval |
| 官方文档 | https://deepeval.com/docs （指标页：`metrics-g-eval`、`metrics-task-completion`、`metrics-tool-correctness` 等） |

下文每条 API 口径都以**实际安装的 4.3.6 包源码与官方文档双向核对**为准，不以旧版本教程为准。

## 指标目录（真实框架调用，无手写打分）

服务内没有任何自研评分算法：每个分数都来自 DeepEval 指标类的 `measure(LLMTestCase)`；跑不了的指标返回结构化状态（`blocked` / `failed` / `skipped` / `timeout`），**绝不用自造数字顶替**。

| metric key | DeepEval 类 | 类型 | 适用条件（4.3.6 核对） |
|---|---|---|---|
| `tool_correctness` | `ToolCorrectnessMetric` | **确定性** | 需要 `tools_called` 与 `expected_tools`。不传 `available_tools` 时只做确定性比对（工具名；本阶段不比参数/输出），官方文档确认 LLM 仅在传 `available_tools` 做最优性判断时介入，终分取两者最小值。本服务不传 `available_tools`，故无模型调用（见下方注 1 的守卫模型）。 |
| `exact_match` | `ExactMatchMetric` | **确定性** | 需要 `expected_output`，与 `actual_output` 精确比对。缺失时返回 `skipped`。 |
| `pattern_match` | `PatternMatchMetric`（每个模式一个实例） | **确定性** | 需要 `expected_patterns`。注 2：4.3.6 实现为对**全文** `fullmatch`，模式须写成 `.*关键字.*` 形式。 |
| `g_eval` | `GEval` | **LLM-as-Judge** | 需要评估模型凭据；以调用方的 `acceptance_criteria` 作为 criteria，`evaluation_params` 取 INPUT / ACTUAL_OUTPUT（有 `expected_output` 时加 EXPECTED_OUTPUT）。 |
| `task_completion` | `TaskCompletionMetric` | **LLM-as-Judge** | 需要评估模型凭据。官方主路径是基于 tracing（`@observe`）从执行轨迹提取任务与结果；本阶段走 `LLMTestCase` 端到端路径并原样记录框架行为，是否等价于轨迹路径**未验证**，列入第二阶段与 #69/#70 证据链对齐。 |

注 1（守卫模型）：4.3.6 的 `ToolCorrectnessMetric.__init__` 会急切初始化一个评审模型（源码 `initialize_model`），但在无 `available_tools` 时 `measure()` 从不调用它（已读装机源码确认）。为避免「为确定性分数被迫塞一个密钥」，本服务传入 `app/guard_model.py` 的 `DeterministicGuardModel`（DeepEval 官方自定义模型扩展点）：其生成方法全部抛错——若将来框架在确定性路径上真调用了模型，评估会**响亮失败**而不是悄悄产出假分数。

注 2：`PatternMatchMetric` 在 4.3.6 的签名是 `PatternMatchMetric(pattern=...)`（单模式），且 `measure()` 用 `re.fullmatch` 比对去除首尾空白的完整输出。夹具中的模式已按此口径编写。

## HTTP API

统一信封（与平台接口契约同形）：`{"code": 0, "msg": "ok", "data": {...}}`。

- `GET /health` → 服务名、DeepEval 版本、评审模型是否已配置、可用 metric key 列表。
- `POST /evaluate` → 请求体：

```json
{
  "task_ref": "调用方引用（仅回显，服务不据此存任何状态）",
  "input": "任务输入",
  "actual_output": "实际产出",
  "acceptance_criteria": ["验收标准 1", "验收标准 2"],
  "expected_output": "期望产出（可选）",
  "tools_called": [{"name": "run_tests", "input_parameters": {}, "output": "..."}],
  "expected_tools": [{"name": "run_tests"}],
  "expected_patterns": [".*全部通过.*"],
  "metrics": ["tool_correctness", "exact_match", "pattern_match", "g_eval", "task_completion"],
  "timeout_seconds": 120
}
```

响应 `data.results[]` 每项含：`metric_key`、`metric`（DeepEval 类名）、`deepeval_version`、`kind`（`deterministic` / `llm_judge`）、`status`（`completed` / `blocked` / `failed` / `timeout` / `skipped`）、`score`、`threshold`、`success`、`reason`、`error`、`duration_ms`。`data.status`：全部完成 `completed`、部分完成 `partial`、无一完成 `failed`。非法请求返回 HTTP 422 的同形结构化错误；未知 metric key 返回该项 `failed` 而不是整请求崩溃。`GET /health` 的 `data.limits` 暴露当前生效的全部限额（见下两节），供调用方审计。

## 输入约束与 regex 安全子集

所有调用方输入在进入框架/模型调用前先过 Pydantic 约束，超限一律 422 结构化拒绝：`input` / `actual_output` / `expected_output` ≤ 20000 字符；`acceptance_criteria` ≤ 20 条（每条 ≤ 2000 字符）；`tools_called` / `expected_tools` ≤ 50 条（工具名 ≤ 128 字符、输出与序列化后的 `input_parameters` ≤ 4000 字符）；`metrics` ≤ 10 项；`expected_patterns` ≤ 10 条；`timeout_seconds` 必须为有限数且在 (0, 600] 内（`Infinity` / `NaN` 同样拒绝）。

`expected_patterns` 只接受**安全 regex 子集**（`app/models.py` 的 `validate_safe_pattern`）：长度 ≤ 200、必须可编译、量化符 ≤ 20 个、禁止反向引用、禁止除 `(?:...)` 外的 `(?...)` 构造、禁止嵌套量化（如 `(a+)+`、`(.*)*`——灾难性回溯的典型形状）。Python 的 `re` 引擎没有执行超时，不可信模式一律在校验期拒绝、从不执行。本服务仅监听 loopback 是演示边界；生产鉴权与多租户隔离是第二阶段在 SSM 侧的职责，本服务不持有任何平台数据。

## 超时语义与资源限额（重要边界）

本服务的 per-metric 超时是**软超时（等待超时），不是 hard timeout**：`asyncio.wait_for(asyncio.to_thread(...))` 超时只让 HTTP 处理方**停止等待**，无法取消工作线程与已发出的模型请求，后台工作可能继续运行并继续计费，直至其自身结束。`timeout` 结果的错误信息按此如实表述。后台工作靠以下三层在源头设界，而不是靠等待超时冒充取消：

- **并发上限**：信号量限制同时执行的 metric 数（`EVAL_MAX_CONCURRENT_METRICS`，默认 4）。
- **请求预算**：`/evaluate` 同时在途 ≤ `EVAL_MAX_INFLIGHT_REQUESTS`（默认 8）、每分钟 ≤ `EVAL_MAX_REQUESTS_PER_MINUTE`（默认 60）；超预算在启动任何框架/模型工作**之前**返回结构化 429，避免客户端反复超时累积无界后台工作。
- **评审客户端请求级超时**：DeepEval 的 OpenAI 模型封装按 `DEEPEVAL_PER_ATTEMPT_TIMEOUT_SECONDS` 给每次请求设 `timeout`（已核对 4.3.6 装机源码）；本服务经 `EVAL_JUDGE_ATTEMPT_TIMEOUT_SECONDS`（默认 60 秒）与 `EVAL_JUDGE_MAX_ATTEMPTS`（默认 2）显式定值（运维直接设置的 `DEEPEVAL_*` 优先），这才是真正切断慢模型请求的机制。生效值可在 `/health` 的 `limits.judge_client` 查到。

## 凭据、数据发送范围与费用口径

- 凭据只从环境变量读：`OPENAI_API_KEY`（由 DeepEval 本身读取）、`EVAL_JUDGE_MODEL`（默认 `gpt-5.4`，为 4.3.6 文档标注的 TaskCompletionMetric 默认值）。仓库只提交 `.env.example` 占位，**不提交任何真实密钥**。
- 数据发送范围：确定性指标**不发送任何数据**（本地计算）。LLM-as-Judge 指标会把 `input`、`actual_output`、以及（如提供）`expected_output`、`acceptance_criteria`、`tools_called` 名称发送给所配置的评审模型供应商。DeepEval 遥测在本服务默认关闭（`DEEPEVAL_TELEMETRY_OPT_OUT=YES`，在包初始化时设置）；未配置 `CONFIDENT_API_KEY`，评估结果不上传 Confident AI 平台。
- 费用口径：确定性指标零模型费用。Judge 指标按评审模型的 token 计费：每次 `g_eval` / `task_completion` 调用约消耗输入（任务与产出全文 + 框架生成的评估步骤）与输出（评分与理由）各一次模型调用的量级，具体以供应商账单为准。本服务已设并发上限、请求预算与评审客户端单次请求超时（见「超时语义与资源限额」），可限制后台工作的累积规模；但不做费用估算与按空间计费限额，那是第二阶段生产接入的职责。另外注意软超时语义：等待超时后后台的模型请求仍可能完成并计费。
- 安全边界：不要把其他空间的数据、凭据或完整记忆放进评估请求；跨空间隔离与证据归属是第二阶段（依赖 #70 隔离契约）在 SSM 侧强制的，本独立服务不持有任何平台数据。

## 运行与测试

```bash
cd eval-service
python3 -m venv .venv
.venv/bin/pip install -r requirements-freeze.txt   # 或 requirements.txt（仅直接依赖锁定）
cp .env.example .env                               # 需要 Judge 指标时填 OPENAI_API_KEY
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8091
```

测试分三组，互不冒充：

```bash
.venv/bin/python -m pytest tests -q
# 真实框架确定性调用 + API/故障回归（超时、非法请求、未知指标、Judge 未配置）
# + 输入约束与请求预算回归（tests/test_input_limits.py）。
# fake/mock 只出现在 test_api.py / test_input_limits.py 且只用于故障注入。

OPENAI_API_KEY=... .venv/bin/python -m pytest tests/test_judge_real.py -v
# 真实 Judge 调用组。无凭据时整组以 BLOCKED 原因 skip，不伪造通过。
```

CI：`.github/workflows/eval-service-tests.yml` 在涉及 `eval-service/**` 的 PR 上独立运行上述 pytest；CI 不提供 `OPENAI_API_KEY`，Judge 组保持 BLOCKED skip，不会被报为通过。

Java/SSM 侧连通冒烟（独立 JDK 程序，不改 SSM 业务代码）：客户端按平台编译目标 **Java 8** 编写（`HttpURLConnection`，不用 JDK 11 的 `HttpClient` 与 JDK 15 文本块），并逐项**解析** JSON 断言字段（信封 `code`、每项结果的 `metric_key` / `metric` / `kind` / `status` / `score` / `deepeval_version`），不做子串 contains 判断。

```bash
JAVA_HOME=<jdk8+> bash smoke/run-smoke.sh
# 起服务 -> EvalServiceSmoke 调 /health 与 /evaluate 并逐项校验结构化结果 -> 停服务
```

## 本次验证记录（2026-12-01，沙箱环境）

- ✅ DeepEval 4.3.6 真实安装成功（PyPI 可达），指标 API 以装机源码核对。
- ✅ 确定性指标真实跑通（夹具 `fixtures/cases.json` 两例：达标例全 1.0、跑题例全 0.0）：`ToolCorrectnessMetric`、`ExactMatchMetric`、`PatternMatchMetric`。pytest：11 passed。
- ✅ 真实套接字 HTTP 验证：curl 调 `/health` 与 `/evaluate` 拿到结构化结果（确定性四项 1.0，`g_eval` 返回 `blocked`）。
- ✅ API/故障回归：非法请求 422 结构化错误、未知指标结构化失败、单指标超时结构化 `timeout`、Judge 未配置时两项 Judge 指标 `blocked` 且分数为 null。

CR 修订轮（2026-12-01，针对 PR #79 维护者 CR）：

- ✅ pytest 全量 **22 passed, 2 skipped**（新增 `tests/test_input_limits.py` 11 项：输入上限、非有限 timeout、危险 regex 拒绝、安全 regex 仍可用、请求预算 429、软超时措辞、`/health` 限额暴露；2 skipped 即 Judge 真实调用组，保持 BLOCKED）。
- ✅ 真实套接字复验 `/health`：`limits` 块实时返回 `timeout_semantics=soft_wait_timeout`、并发/在途/速率限额与 `judge_client`（单次请求超时 60.0 秒、最多 2 次尝试）。
- ✅ Java smoke 以 `javac --release 8` 编译通过，字节码 major version 52（Java 8），且源码无 `java.net.http` 与文本块。
- ⚠️ Java smoke 的**实际运行**在沙箱仍被 JVM 出站 TCP 环境策略拦截（`Invalid Http response`，与 BLOCKED 清单第 2 条同一限制）；服务侧已由 curl 真实套接字验证无碍，客户端逻辑由 pytest 的等价断言与逐项解析代码复核覆盖，用户侧可一键复现（见下）。

## BLOCKED 清单（未验证，不得视为通过）

1. **LLM-as-Judge 真实调用**（`g_eval`、`task_completion`）：沙箱无 `OPENAI_API_KEY`，整组 skip。用户侧复现：`OPENAI_API_KEY=... .venv/bin/python -m pytest tests/test_judge_real.py -v`。
2. **Java 冒烟的实际运行**：沙箱的 JVM 出站 TCP 被环境策略拦截（与此前 Vika 联调同一限制），`EvalServiceSmoke` 在沙箱内无法连到本地服务（实测 `Invalid Http response`）；脚本已按 Java 8 目标编译验证（字节码 major 52），服务本身经 curl 真实套接字调通。用户侧复现：`JAVA_HOME=<jdk8+> bash smoke/run-smoke.sh`。
3. **端到端链路**（真实 Vika 工单 → 回传证据 → DeepEval 评估 → QLExpress 结算 → Web 展示）：属 Issue #74 验收的整链项，依赖 #69/#70，本阶段未做，不在本次 PR 声称范围。

## 第二阶段拆分（不在本次 PR 范围）

后续按一 Issue 一 PR 另行拆分：SSM 侧评估适配与异步调用、评估结果持久化（按 space_id / 业务任务 / 原生工单与执行尝试 / 证据版本关联）、五维映射与 QLExpress 结算规则 CR、绩效看板展示真实评估与缺失状态。
