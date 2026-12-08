# Issue #194 后端真实验收

适用于 [#196](https://github.com/auvdidao520/digital-employee-platform/pull/196) 与 #193 的本地集成候选 `969b0612c6ee4a37135a7a3fa5ed95dab0104702`。该候选将 `43eb2bcb2d16b41534d30ddc73918c66d2ac7125` 的文件 ID 交付接入独立 Node 附件后端。脚本验收 Java 登录、私有附件、原账号的领导投递与结果接口。手机和电脑上的原版会话界面验收另见 [#194](https://github.com/auvdidao520/digital-employee-platform/issues/194)。

## 运行

Node 24、Tomcat 9 和此检出的 Java WAR。脚本启动全新的回环 Tomcat 和 Node，用临时 SQLite、随机 Java 对等凭据和 WAR 的两个种子账号。Java 旧 Vika 路径在该临时实例中关闭。上传用真实 `JSESSIONID` 走 multipart，可下载原件用于比对，另一账号应得到 404。

```sh
mvn -DskipTests package
node tools/dep-original-leader-real-read.mjs /path/to/apache-tomcat-9 target/digital-employee-platform.war
```

上述命令完成登录和上传后，在缺少模型授权的情况下以状态码 2 退出。要继续，在同一台获准使用的 Dot 云电脑上，由隔离环境的授权人提供已绑定的原数字领导、获准的真实模型、Vika 回环桥接和该实例可读的原生审计库。取证针对项目 CI 固定的 Vika `7143a7ea43cad958befb783e44a567ff9bb709a7` 的原生活动格式，默认验证 Pi Router；另支持下述尚待真实授权联验的 Codex Router 证据检查。使用隔离领导自己的存储目录和独占实例，保留原生活动的工具输入输出。生产、他人的领导、测试替身和宿主默认凭据均不属于此次授权。

将下面的占位值替换为授权人提供的配置，保存在仅本人可读写的文件（`chmod 600`）。`model` 是授权记录中的模型标识，脚本据此记录授权，实际执行需要所选 Router 的原生调用、输出和 token 记账共同佐证。`nativeDb` 必须是获准运行时私有目录下 `superagent.sqlite3` 的绝对路径。脚本只读这一数据库，并核对同目录的运行绑定标记与桥接健康响应。真实模型密钥应由授权方保管在隔离 Vika 中。

```json
{
  "scope": "dep194-isolated-real-leader",
  "approvalRef": "APPROVAL-REFERENCE",
  "model": "provider/model",
  "port": 18498,
  "token": "REPLACE_WITH_AUTHORIZED_ISOLATED_BRIDGE_TOKEN",
  "expectedBinding": "REPLACE_WITH_AUTHORIZED_RUNTIME_BINDING_UUID",
  "nativeDb": "/absolute/private/isolated-vika/superagent.sqlite3"
}
```

```sh
node tools/dep-original-leader-real-read.mjs /path/to/apache-tomcat-9 target/digital-employee-platform.war /absolute/private/approval.json
```

### Codex Router（验收检查已补，真实模型尚未联验）

在获准隔离实例的配置中将 Router 模型明确设为 `gpt-6.2-sol`，推理强度设为 `medium`，确认 Vika 已持久化这两项选择。脚本在投递前只读这三项运行状态，不把授权文件的声明当成生效配置。给审批文件额外写 `"runtime":"codex"` 并将 `model` 设为 `gpt-6.2-sol`；不复用其他环境的登录凭据。试验仅支持 Linux 受控路径：默认 `<dataDir>/dep-state/attachments`，且路径不含空格或特殊字符。不自动选择其它模型或读取路径。

依据 [Vika Codex 事件适配](https://github.com/volcengine/OpenViking/blob/7143a7ea43cad958befb783e44a567ff9bb709a7/superagent/packages/daemon/src/codex.mjs#L797-L873)，脚本要求同一入站、原始绑定、同一线程和轮次：开始事件明确记录模型和推理强度，`personal_agent.get_message_media` 针对原消息成功返回预期绝对路径，单条 `cat -- <该路径>` 工具执行退出码为 0 且输出等于本次文件原文，随后本轮模型和原始报告正文都引用随机标记。封装不能证明是这条只读命令、结果不完整、轮次不一致或模型字段缺失时，不判通过。工具调用事件与真实模型生成需分别验证。

可独立跑 `node --test node-platform/test/codex-attachment-audit.test.mjs` 检查日志判定，不能把这些用例当作真实模型实读。

## 证据判定

1. `private-upload` 表示真实上传返回附件 ID，原主下载字节一致，另一 Java 账号下载返回 404。每次生成 192 位随机值，验收标记只写进 UTF-8 文本正文。文件名、投递文本、请求 ID 和入站事件的附件元数据均独立于标记。
2. `queued` 表示同一原版 Java 会话向本账号的已绑定领导发送了 `text`、`requestId`、`attachmentId`，真实桥接确认入队。复用同一请求 ID 复验投递账本，键值应相同且只有一条记录。
3. `leader-read-passed` 要求该投递的 Vika 原始轮次报告在成果正文准确复述标记，原账号结果接口返回同一报告，另一账号被拒绝。原生审计还要在绑定运行时中按 `dep-task-<attemptKey>-a1` 找到同一入站事件。使用默认 Pi 模式时，该事件所属的领导 Pi Router 须成功调用 `get_message_media` 取得附件路径、以 `read` 读取同一路径、在工具结果中收到该行，随后在自身的模型正文中复述该行。脚本还要求该领导轮次正常完成且有输出 token 记录。Worker 报告单独出现、模型自称已读或只有队列状态都不能满足这组条件。
4. 退出码 0 表示全部后端检查通过，1 表示检查或运行失败，2 表示缺少授权、绑定或原生证据。日志可作为脱敏的索引，关联附件、请求、投递、工单、轮次、报告和原生活动编号，并记录标记 SHA-256。保留已获准隔离实例的原生记录供人工复查。脚本清理自己创建的 Tomcat、Node 和临时数据库。提交之后若执行失败或缺少原生审计，依据已报告的投递 ID 核对隔离实例中的原工单。

## 本次隔离运行

在 `969b0612` 上使用 Node v24.22.3、Tomcat 9.0.111 和已构建的隔离 WAR。WAR 来自 `7849d493` 的 Java 实验克隆，该提交的 `src` 与 `pom.xml` Git 对象和 `969b0612` 一致。WAR SHA-256 为 `7436d0e3bbd861218f32a69aa11c8bba7085af09234d9546f2429e2700ee342e`。

- `node --check`、`--help` 和原 Java 会话集成脚本均通过。原脚本复查了 5 MiB 边界、跨账号拒绝、Node 重启后下载、原版注销与停用，以及缺少领导授权时未创建投递。
- 新脚本以两个实际 Java 登录完成上传、本人字节比对和跨账号 404，附件 ID 为 `7972d2ff-b582-4600-a13d-1234583e8381`。缺少模型授权时记录 `blocked` 并以状态码 2 退出。无效授权文件也在隔离服务启动之前被拒绝。
- 本次缺少获准的真实隔离业务模型及对应领导运行时授权。Vika 投递、领导读取、报告和授权的运行时审计分支待真实运行验证。
