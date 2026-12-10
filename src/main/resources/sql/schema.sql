-- 人工智能数字员工任务协作与绩效评估平台 · 建表脚本（SQLite 方言）
-- 本文件是建表脚本的唯一事实源（Issue #52：仓库根目录旧副本已删除，勿再另存一份）。
-- 应用启动时由 DatabaseInitializer 从 classpath 自动执行（空库才执行），一般无需手工运行；
-- 如需手工初始化：sqlite3 data/dep.db < src/main/resources/sql/schema.sql 后再导入同目录 seed.sql

-- 系统用户（登录账号；account_type：OWNER 空间主人 / OPS_ADMIN 平台运营管理员，Issue #30）
CREATE TABLE IF NOT EXISTS sys_user (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    username        VARCHAR(50)  NOT NULL UNIQUE,
    password        VARCHAR(100) NOT NULL,
    real_name       VARCHAR(50),
    role            VARCHAR(20),
    account_type    VARCHAR(20)  DEFAULT 'OWNER',
    status          VARCHAR(20)  DEFAULT '启用',
    must_change_pwd INT          DEFAULT 0,
    pwd_version     INT          DEFAULT 0,
    last_login_time DATETIME,
    create_time     DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 数字员工（Worker，原型为 OVSA 实例）
CREATE TABLE IF NOT EXISTS digital_employee (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    name        VARCHAR(50)  NOT NULL,
    role_type   VARCHAR(20),
    skills      VARCHAR(255),
    status      VARCHAR(20)  DEFAULT '空闲',
    base_model  VARCHAR(100),
    vika_instance VARCHAR(100),
    total_tasks INT          DEFAULT 0,
    avg_score   DECIMAL(5,1) DEFAULT 0,
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    -- 软删除/归档（Issue #51 CR 修订）：员工行不物理删除，归档后退出在册视图与派单候选，
    -- 执行快照、配置与绩效等历史审计证据全部保留
    archived    INT          DEFAULT 0,
    archived_time DATETIME
);

-- 智能体运行配置（Issue #24，与 digital_employee 一对一）
CREATE TABLE IF NOT EXISTS agent_config (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    employee_id      INT NOT NULL UNIQUE,
    system_prompt    TEXT,
    tools            VARCHAR(1000),
    memory_enabled   INT          DEFAULT 1,
    temperature      DECIMAL(3,2) DEFAULT 0.70,
    max_tokens       INT          DEFAULT 2048,
    concurrency_limit INT         DEFAULT 2,
    daily_task_limit INT          DEFAULT 30,
    update_time      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 智能体执行上下文快照（Issue #24，任务分配时按当时配置生成，事后改配置不回改）
CREATE TABLE IF NOT EXISTS agent_task_context (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    task_id          INT NOT NULL UNIQUE,
    employee_id      INT NOT NULL,
    system_prompt    TEXT,
    tools            VARCHAR(1000),
    memory_enabled   INT,
    temperature      DECIMAL(3,2),
    max_tokens       INT,
    concurrency_limit INT,
    daily_task_limit INT,
    dispatch_mode    VARCHAR(20),
    history_context  TEXT,
    execution_context TEXT,
    create_time      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 协作任务（status：待派发 / 待接单 / 执行中 / 待审核 / 已完成）
CREATE TABLE IF NOT EXISTS task (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    title          VARCHAR(200) NOT NULL,
    content        TEXT,
    priority       VARCHAR(10)  DEFAULT '中',
    status         VARCHAR(20)  DEFAULT '待派发',
    creator_id     INT,
    assignee_id    INT,
    required_skill VARCHAR(100),
    deliverable    VARCHAR(500),
    deadline       DATETIME,
    create_time    DATETIME DEFAULT CURRENT_TIMESTAMP,
    submit_time    DATETIME,
    finish_time    DATETIME,
    score          DECIMAL(5,1),
    reject_count   INT DEFAULT 0,
    transfer_count INT DEFAULT 0,
    vika_session_id VARCHAR(100),
    request_key TEXT
);
-- 发布幂等（Issue #429）：request_key = 创建人:提交编号，同一次发布回执丢失后
-- 重试命中唯一索引取回原工单；不带编号的建单（定时/内部）为 NULL，互不冲突。
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_request ON task(request_key);

-- 子任务
CREATE TABLE IF NOT EXISTS sub_task (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    task_id INT NOT NULL,
    name    VARCHAR(200) NOT NULL,
    done    INTEGER DEFAULT 0,
    sort_no INT DEFAULT 0
);

-- 执行步骤（Worker 留痕）
CREATE TABLE IF NOT EXISTS task_step (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    task_id   INT NOT NULL,
    content   VARCHAR(500) NOT NULL,
    source    VARCHAR(20) DEFAULT '平台',
    step_time DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 协作留言
CREATE TABLE IF NOT EXISTS task_comment (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    task_id     INT NOT NULL,
    author_name VARCHAR(50),
    content     VARCHAR(1000) NOT NULL,
    request_key TEXT,
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_comment_request ON task_comment(task_id, request_key);

-- 绩效记录（一次结算一条，历史不回改）
CREATE TABLE IF NOT EXISTS performance_record (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    task_id          INT,
    employee_id      INT NOT NULL,
    quality_score    DECIMAL(5,1),
    efficiency_score DECIMAL(5,1),
    business_score   DECIMAL(5,1),
    compliance_score DECIMAL(5,1),
    cost_score       DECIMAL(5,1),
    total_score      DECIMAL(5,1),
    employee_name    VARCHAR(50),
    employee_role    VARCHAR(20),
    create_time      DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 评分规则（每空间一行：五维权重 + QLExpress 公式，Issue #64 起按空间隔离）
CREATE TABLE IF NOT EXISTS score_rule (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    weight_quality     INT NOT NULL DEFAULT 35,
    weight_efficiency  INT NOT NULL DEFAULT 20,
    weight_business    INT NOT NULL DEFAULT 20,
    weight_compliance  INT NOT NULL DEFAULT 15,
    weight_cost        INT NOT NULL DEFAULT 10,
    formula            VARCHAR(500) NOT NULL,
    update_time        DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 系统配置（键值，Issue #30 系统设置：当前仅 registration_open 开放注册开关）
CREATE TABLE IF NOT EXISTS sys_config (
    config_key   VARCHAR(50) PRIMARY KEY,
    config_value VARCHAR(200),
    update_time  DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 空间归属清单（Issue #64 / PR #67 第二轮 CR）：存量迁移逐行归属决定留痕（表/行/原归属/新归属/依据），供审计与隔离数据人工认领核对
CREATE TABLE IF NOT EXISTS space_attribution_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name    VARCHAR(50) NOT NULL,
    row_id        INT NOT NULL,
    from_space_id INT,
    to_space_id   INT NOT NULL,
    basis         VARCHAR(30) NOT NULL,
    create_time   DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 运营审计日志（Issue #30：只记录平台管理员的运营动作，普通用户侧不产生）
CREATE TABLE IF NOT EXISTS ops_audit_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    operator    VARCHAR(50) NOT NULL,
    action      VARCHAR(50) NOT NULL,
    target      VARCHAR(100),
    result      VARCHAR(200),
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 定时任务执行记录（Issue #30 运行监控：由各定时任务真实写入，无记录即无数据，不编造）
CREATE TABLE IF NOT EXISTS job_run_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_name    VARCHAR(100) NOT NULL,
    result      VARCHAR(20),
    summary     VARCHAR(500),
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 定时任务（总纲 #32 PR-B）
CREATE TABLE IF NOT EXISTS scheduled_task (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    name          VARCHAR(100) NOT NULL,
    cron_expr     VARCHAR(100) NOT NULL,
    preset        VARCHAR(20)  DEFAULT 'CUSTOM',
    task_title    VARCHAR(200) NOT NULL,
    task_content  TEXT,
    required_skill VARCHAR(100),
    assignee_id   INT,
    enabled       INT          DEFAULT 1,
    last_run_at   DATETIME,
    next_run_at   DATETIME,
    create_time   DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS scheduled_task_run (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    schedule_id INT NOT NULL,
    task_id     INT,
    run_time    DATETIME DEFAULT CURRENT_TIMESTAMP,
    result      VARCHAR(500)
);

-- 知识库（总纲 #32 PR-C）
CREATE TABLE IF NOT EXISTS knowledge_entry (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id        INT,
    title              VARCHAR(200) NOT NULL,
    category           VARCHAR(50),
    content            TEXT,
    source_type        VARCHAR(20) DEFAULT '手动',
    source_employee_id INT,
    source_task_id     INT,
    create_time        DATETIME DEFAULT CURRENT_TIMESTAMP,
    update_time        DATETIME DEFAULT CURRENT_TIMESTAMP
);
