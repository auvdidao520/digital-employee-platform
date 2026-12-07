# 数字员工平台 Node.js 底座

需要 Node.js 24.x，使用内置 `node:sqlite`，无需安装依赖。首次仅用临时数据库和测试账号。Node 版和原 Java 版独立运行。

## 本地试用

在仓库根目录用 Bash 执行。输入自选测试密码时终端不会显示口令。

```bash
cd node-platform
export DEP_NODE_DB="$(mktemp -d)/platform.sqlite"
read -r -s -p '测试密码：' dep_test_password
printf '\n'
printf '%s\n' "$dep_test_password" | npm run account:add -- demo.user '演示用户'
unset dep_test_password
npm start
```

打开 <http://127.0.0.1:3080/>，用刚创建的账号登录。账号为 3–32 位小写字母、数字、点、下划线或短横线，首位为字母或数字。密码为 12–128 个 UTF-8 字节。账号创建命令同时创建其个人空间。再次启动时使用同一个 `DEP_NODE_DB` 可保留账号与空间。

服务仅监听 `127.0.0.1`。`DEP_NODE_PORT` 可调整端口。未设置 `DEP_NODE_DB` 时，数据库位于 `node-platform/data/platform.sqlite`，使用空库初始化。

## HTTP 接口

- `GET /login` 显示登录页，`POST /login` 接收表单字段 `username` 与 `password`。
- `GET /space` 显示个人空间，`GET /api/session` 和 `GET /api/space` 返回当前会话的账号和空间。空间 ID 由后台通过会话查询。
- `POST /logout` 撤销服务端会话。登录和退出表单要求同源请求。会话最长 8 小时。

未来的账号内业务路由可复用存储层的 `principalForSession`，以返回的 `accountId` 和 `spaceId` 作为服务端范围。密码使用 [OWASP 推荐的 scrypt 参数配置之一](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)，每个账号有独立随机盐；数据库只保留会话令牌摘要。

在 `node-platform/` 下运行 `npm test`。测试通过实际 Node 入口启动临时服务，并在隔离的 SQLite 文件中创建随机口令的测试账号。


## 团队与待验证实例

仅负责本机平台的管理员可以在终端登记成员。实例标识是人工登记用的唯一名字，不是地址或登录凭据：

```bash
npm run member:add -- demo.user leader '数字领导' demo-leader
npm run member:add -- demo.user employee '技术助理' demo-tech
```

登录后从「个人空间」切到「我的团队」。成员只对所属账号可见，登记后统一显示「待验证」，不会启动或连接 Vika。重复标识、重复领导和不存在的账号会被拒绝。原 Node.js 底座数据库会自动增量升级，账号与会话保留；仍不要与 Java 版共用数据库。

### 本机桥接预检（不激活）

本机管理员可检查已登记在指定账号下的实例标识。先按宿主部署记录独立核对桥接端口、预期标记和令牌；不要把刚从健康响应读出来的值当作预期值。令牌由宿主向命令进程提供为 `DEP_BRIDGE_TOKEN`，不要写入文档、仓库或命令参数。

```bash
npm run member:check-bridge -- <账号> <实例标识> <桥接端口> <预期标记>
```

`bridge-confirmed` 只表示本机桥接通过认证、就绪且标记匹配。端口不从网页接受，检查不发送任务、不改绑定状态，不替代宿主身份、独立存储、OpenViking 权限和 #69 实例端到端验证。浏览器仍显示「待验证」。

### 员工登记与实例绑定记录

员工与 Vika 绑定分开保存。已登记员工的原有实例标识会随 Node.js 数据库升级迁入第 1 代绑定；姓名、所属空间和员工编号不变。每个员工最多有一条未归档绑定，已有标识不能再登记给其他员工。

现阶段新增和迁移的绑定一律待验证。预检仍是只读操作，不会激活绑定或派单；本次也不新增归档界面、管理员账号或 Vika 自动启动入口。

### 单宿主 Vika 部署清单预检（只读）

运维可以在启动或登记实例前运行 `npm run --silent vika:check-inventory -- <部署清单.json>`。清单应列出**同一宿主上的全部**平台实例，每条仅填六项：`bindingKey`（登记标识）、`runtimeId`（宿主内实例标识）、`workspace`、`dataDir`（已存在的绝对目录）、`bridgePort`（整数）、`expectedBinding`（已独立取得的桥接 UUID）。外层写 `{"version":1,"instances":[...]}`，不要放令牌。工具会指出冲突的记录编号和字段，不回显清单内容。当前只支持 Linux 同一挂载命名空间的普通目录；比较 Linux 挂载映射下的实际目录（包括 bind mount 别名）。如果实例目录内部另有挂载、路径经过不同层级的额外挂载，或挂载关系不明确，预检不会通过；不验证跨容器的挂载命名空间。

`inventory-consistent` 只是清单内部一致，不代表活进程实际使用了这些配置、不代表知识库权限已经验证，也**不会**激活绑定或派单。

### 读取原生工单结果（内部接口）

Node.js 内部已有按本次派工编号读取桥接结果的方法。它只连本机桥接，校验请求绑定标记和响应中的工单编号；找不到原生工单、出现多个匹配、实例更换以及桥接不可用会返回不同状态，均不当成已完成。观察到的全文先用于后端处理，不直接暴露给网页。不改现有 Vika 的「非聊天事件不能直接回复」规则。

本节不新增公开查询地址、不开放待验证的实例、不运行自动轮询，也不修改现有数据库。后续由平台从已授权的分派记录加载实例代际和工单编号，再调用此接口。

用于结果摘要的读取方法是 `readVikaRoundResult`。它只访问支持逐轮查询的桥接，校验相同绑定和完整派工编号，并以原生工单 ID、轮次和报告 ID 识别选中报告。若桥接太旧、找不到报告、报告正文为空或有多个匹配，不会退回旧聚合稿。发现报告不等于已发给用户；平台仍须从同一条经过授权的派工记录取出绑定代际与派工编号。本方法尚未接入网页或自动轮询。
