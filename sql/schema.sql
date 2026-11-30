-- 人工智能数字员工任务协作与绩效评估平台 · 建表脚本
-- 使用方式：先执行本文件建库建表，再执行 seed.sql 导入种子数据
CREATE DATABASE IF NOT EXISTS digital_employee DEFAULT CHARACTER SET utf8mb4;
USE digital_employee;

-- 系统用户（登录账号）
CREATE TABLE IF NOT EXISTS sys_user (
    id          INT PRIMARY KEY AUTO_INCREMENT,
    username    VARCHAR(50)  NOT NULL UNIQUE,
    password    VARCHAR(100) NOT NULL,
    real_name   VARCHAR(50),
    role        VARCHAR(20)  COMMENT '主管 / 查看者',
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 数字员工（Worker，原型为 OVSA 实例）
CREATE TABLE IF NOT EXISTS digital_employee (
    id          INT PRIMARY KEY AUTO_INCREMENT,
    name        VARCHAR(50)  NOT NULL,
    role_type   VARCHAR(20)  COMMENT '客服 / 运营 / 销售 / 财务 / 研发 / 行政',
    skills      VARCHAR(255) COMMENT '技能清单，逗号分隔',
    status      VARCHAR(20)  DEFAULT '空闲' COMMENT '空闲 / 忙碌 / 停用',
    base_model  VARCHAR(100) COMMENT '基座模型',
    total_tasks INT          DEFAULT 0 COMMENT '累计完成任务数',
    avg_score   DECIMAL(5,1) DEFAULT 0 COMMENT '历史平均绩效分',
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 协作任务
CREATE TABLE IF NOT EXISTS task (
    id             INT PRIMARY KEY AUTO_INCREMENT,
    title          VARCHAR(200) NOT NULL,
    content        TEXT,
    priority       VARCHAR(10)  DEFAULT '中' COMMENT '高 / 中 / 低',
    status         VARCHAR(20)  DEFAULT '待派发' COMMENT '待派发 / 待接单 / 执行中 / 待审核 / 已完成',
    creator_id     INT          COMMENT '发布人（sys_user.id）',
    assignee_id    INT          COMMENT '负责员工（digital_employee.id）',
    required_skill VARCHAR(100) COMMENT '所需技能，Router 派单依据',
    deliverable    VARCHAR(500) COMMENT '产出物',
    deadline       DATETIME,
    create_time    DATETIME DEFAULT CURRENT_TIMESTAMP,
    finish_time    DATETIME,
    score          DECIMAL(5,1) COMMENT '验收结算综合绩效分',
    reject_count   INT DEFAULT 0 COMMENT '打回次数（质量维度依据）',
    transfer_count INT DEFAULT 0 COMMENT '转交次数（合规维度依据）'
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 子任务
CREATE TABLE IF NOT EXISTS sub_task (
    id      INT PRIMARY KEY AUTO_INCREMENT,
    task_id INT NOT NULL,
    name    VARCHAR(200) NOT NULL,
    done    TINYINT(1) DEFAULT 0,
    sort_no INT DEFAULT 0
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 执行步骤（Worker 留痕）
CREATE TABLE IF NOT EXISTS task_step (
    id        INT PRIMARY KEY AUTO_INCREMENT,
    task_id   INT NOT NULL,
    content   VARCHAR(500) NOT NULL,
    step_time DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 协作留言
CREATE TABLE IF NOT EXISTS task_comment (
    id          INT PRIMARY KEY AUTO_INCREMENT,
    task_id     INT NOT NULL,
    author_name VARCHAR(50),
    content     VARCHAR(1000) NOT NULL,
    create_time DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 绩效记录（一次结算一条，历史不回改）
CREATE TABLE IF NOT EXISTS performance_record (
    id               INT PRIMARY KEY AUTO_INCREMENT,
    task_id          INT COMMENT '来源任务，历史补录可为空',
    employee_id      INT NOT NULL,
    quality_score    DECIMAL(5,1),
    efficiency_score DECIMAL(5,1),
    business_score   DECIMAL(5,1),
    compliance_score DECIMAL(5,1),
    cost_score       DECIMAL(5,1),
    total_score      DECIMAL(5,1),
    create_time      DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 评分规则（单行配置：五维权重 + QLExpress 公式）
CREATE TABLE IF NOT EXISTS score_rule (
    id                 INT PRIMARY KEY AUTO_INCREMENT,
    weight_quality     INT NOT NULL DEFAULT 35,
    weight_efficiency  INT NOT NULL DEFAULT 20,
    weight_business    INT NOT NULL DEFAULT 20,
    weight_compliance  INT NOT NULL DEFAULT 15,
    weight_cost        INT NOT NULL DEFAULT 10,
    formula            VARCHAR(500) NOT NULL COMMENT 'QLExpress 表达式',
    update_time        DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;
