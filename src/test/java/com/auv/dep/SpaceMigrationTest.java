package com.auv.dep;

import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.springframework.context.support.ClassPathXmlApplicationContext;

import javax.sql.DataSource;
import java.io.File;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * 存量旧库空间归属迁移测试（Issue #64 / PR #67 Review 第 1 条）：
 * 构造一个空间隔离之前的旧结构数据库（全部业务表无 space_id 列），其中旧 task 带
 * 多种 creator_id（种子 OWNER、另外两个已注册 OWNER、无创建者、创建者不存在、
 * 创建者为运营账号），并带任务子数据、绩效、知识、定时等关联数据。
 * 先做只读盘点断言分布（迁移口径的证据），再经真实启动流程（SmokeTestContext 打开
 * 应用上下文，DatabaseInitializer 执行迁移）验证（口径经 PR #67 第二轮 CR 修订）：
 * 1. task 按 creator_id 归属：有明确 OWNER 创建者的归创建者空间；
 *    无创建者、创建者不存在或非 OWNER 的无证据 → 进隔离空间（space_id=0），不归种子；
 * 2. 子数据跟随父任务，绩效跟随任务，定时运行记录跟随定时任务；
 *    孤儿行与无 task 的绩效无证据 → 隔离；
 * 3. 无创建者信息的表按种子指纹归属：命中 seed 显式 id 的归种子空间，指纹外 → 隔离；
 * 4. 迁移前生成 .pre-space-v2.bak 备份，逐行归属决定写入 space_attribution_log 清单；
 * 5. 隔离数据对种子主人与另一 OWNER 的服务层查询均不可见；
 * 6. 记录一条不丢，迁移后无任何未归属行；重启再跑迁移结果不变（幂等）。
 */
public class SpaceMigrationTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static final String[] SPACE_TABLES = {
            "digital_employee", "agent_config", "agent_task_context", "task", "sub_task",
            "task_step", "task_comment", "performance_record", "score_rule",
            "knowledge_entry", "scheduled_task", "scheduled_task_run"
    };

    private static ClassPathXmlApplicationContext ctx;
    private static File dbFile;

    @BeforeClass
    public static void buildOldDatabaseAndMigrate() throws Exception {
        dbFile = new File(databaseDir.getRoot(), "smoke.db");
        Class.forName("org.sqlite.JDBC");
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + dbFile.getAbsolutePath());
             Statement st = conn.createStatement()) {
            for (String ddl : OLD_SCHEMA) {
                st.execute(ddl);
            }
            for (String dml : FIXTURE) {
                st.execute(dml);
            }
        }
        assertInventoryBeforeMigration();
        // 真实启动流程：sys_user 已存在 → 跳过建表种子 → ensure* 迁移链执行空间归属
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    /** 只读盘点：旧 task 按 creator_id 的分布与各表未归属行数（仅 SELECT） */
    private static void assertInventoryBeforeMigration() throws Exception {
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + dbFile.getAbsolutePath());
             Statement st = conn.createStatement()) {
            Map<String, Integer> byCreator = new HashMap<>();
            try (ResultSet rs = st.executeQuery(
                    "SELECT creator_id, COUNT(*) FROM task GROUP BY creator_id")) {
                while (rs.next()) {
                    int creator = rs.getInt(1);
                    byCreator.put(rs.wasNull() ? "NULL" : String.valueOf(creator), rs.getInt(2));
                }
            }
            assertEquals(Integer.valueOf(1), byCreator.get("1"));
            assertEquals(Integer.valueOf(1), byCreator.get("2"));
            assertEquals(Integer.valueOf(1), byCreator.get("3"));
            assertEquals(Integer.valueOf(1), byCreator.get("4"));
            assertEquals(Integer.valueOf(1), byCreator.get("999"));
            assertEquals(Integer.valueOf(1), byCreator.get("NULL"));
            assertEquals(6, count(st, "SELECT COUNT(*) FROM task"));
            assertEquals(4, count(st, "SELECT COUNT(*) FROM task_step"));
            assertEquals(3, count(st, "SELECT COUNT(*) FROM performance_record"));
        }
    }

    @Test
    public void tasksAttributedByCreator() throws Exception {
        assertEquals(Integer.valueOf(1), spaceOf("task", 101)); // 种子 OWNER 创建
        assertEquals(Integer.valueOf(2), spaceOf("task", 102)); // OWNER alice 创建 → 归 alice 空间
        assertEquals(Integer.valueOf(3), spaceOf("task", 103)); // OWNER bob 创建 → 归 bob 空间
        assertEquals(Integer.valueOf(0), spaceOf("task", 104)); // 无创建者 → 无证据，隔离
        assertEquals(Integer.valueOf(0), spaceOf("task", 105)); // 创建者账号不存在 → 隔离
        assertEquals(Integer.valueOf(0), spaceOf("task", 106)); // 创建者是运营账号（非 OWNER）→ 隔离
    }

    @Test
    public void childDataFollowsParentTask() throws Exception {
        assertEquals(Integer.valueOf(2), spaceOf("sub_task", 1));
        assertEquals(Integer.valueOf(3), spaceOf("sub_task", 2));
        assertEquals(Integer.valueOf(2), spaceOf("task_step", 1));
        assertEquals(Integer.valueOf(2), spaceOf("task_step", 2));
        assertEquals(Integer.valueOf(3), spaceOf("task_step", 3));
        assertEquals(Integer.valueOf(0), spaceOf("task_step", 4)); // 孤儿步骤（父任务不存在）→ 隔离
        assertEquals(Integer.valueOf(2), spaceOf("task_comment", 1));
        assertEquals(Integer.valueOf(2), spaceOf("agent_task_context", 1));
        assertEquals(Integer.valueOf(2), spaceOf("performance_record", 1)); // 跟随任务 102
        assertEquals(Integer.valueOf(3), spaceOf("performance_record", 3)); // 跟随任务 103
        assertEquals(Integer.valueOf(0), spaceOf("performance_record", 2)); // 无 task_id → 无证据，隔离
    }

    @Test
    public void fingerprintTablesSplitBetweenSeedAndQuarantine() throws Exception {
        // 命中种子指纹（seed.sql 显式 id）→ 种子空间
        assertEquals(Integer.valueOf(1), spaceOf("digital_employee", 1));
        assertEquals(Integer.valueOf(1), spaceOf("score_rule", 1));
        assertEquals(Integer.valueOf(1), spaceOf("knowledge_entry", 1));
        assertEquals(Integer.valueOf(1), spaceOf("scheduled_task", 1));
        assertEquals(Integer.valueOf(1), spaceOf("scheduled_task_run", 1)); // 跟随其定时任务
        // 指纹外（旧共享库里其他用户可能创建的行）→ 隔离，不归种子
        assertEquals(Integer.valueOf(0), spaceOf("digital_employee", 9));
        assertEquals(Integer.valueOf(0), spaceOf("knowledge_entry", 9));
        assertEquals(Integer.valueOf(0), spaceOf("scheduled_task", 9));
        assertEquals(Integer.valueOf(0), spaceOf("scheduled_task_run", 2)); // 跟随被隔离的定时任务 9
        // 智能体配置跟随员工：员工 1 的配置归种子，员工 9 的配置随员工隔离
        assertEquals(Integer.valueOf(1), spaceOf("agent_config", 1));
        assertEquals(Integer.valueOf(0), spaceOf("agent_config", 2));
    }

    @Test
    public void backupAndAttributionLogProduced() throws Exception {
        assertTrue("迁移前应生成数据库备份",
                new File(dbFile.getAbsolutePath() + ".pre-space-v2.bak").exists());
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement()) {
            assertTrue("归属清单应记录 creator 依据",
                    count(st, "SELECT COUNT(*) FROM space_attribution_log"
                            + " WHERE basis = 'creator' AND table_name = 'task'") >= 3);
            assertTrue("归属清单应记录隔离决定",
                    count(st, "SELECT COUNT(*) FROM space_attribution_log"
                            + " WHERE to_space_id = 0") >= 8);
            assertTrue("归属清单应记录种子指纹依据",
                    count(st, "SELECT COUNT(*) FROM space_attribution_log"
                            + " WHERE basis = 'seed_fingerprint'") >= 4);
            assertEquals("迁移版本号应落为 2", 2,
                    count(st, "SELECT CAST(config_value AS INT) FROM sys_config"
                            + " WHERE config_key = 'space_migration_version'"));
        }
    }

    @Test
    public void quarantinedDataInvisibleToAllOwners() {
        com.auv.dep.service.TaskService taskService =
                ctx.getBean(com.auv.dep.service.TaskService.class);
        com.auv.dep.service.EmployeeService employeeService =
                ctx.getBean(com.auv.dep.service.EmployeeService.class);
        com.auv.dep.service.KnowledgeService knowledgeService =
                ctx.getBean(com.auv.dep.service.KnowledgeService.class);
        for (int spaceId : new int[]{1, 2, 3}) {
            assertTrue("空间 " + spaceId + " 不应看到被隔离的无创建者任务 104",
                    taskService.list(spaceId, null, null).stream()
                            .noneMatch(t -> t.getId() == 104));
            assertTrue("空间 " + spaceId + " 不应看到被隔离的员工 9",
                    employeeService.list(spaceId).stream()
                            .noneMatch(e -> e.getId() == 9));
            assertTrue("空间 " + spaceId + " 不应看到被隔离的知识条目 9",
                    knowledgeService.list(spaceId, null, null).stream()
                            .noneMatch(k -> k.getId() == 9));
        }
        // 跨空间关联不泄漏：绩效记录 1 随任务 102 归 alice 空间、其员工 1 归种子空间，
        // alice 的排行榜不得因此带出种子空间员工的姓名/岗位
        com.auv.dep.service.PerformanceService performanceService =
                ctx.getBean(com.auv.dep.service.PerformanceService.class);
        assertTrue("alice 空间排行榜不应出现种子空间员工",
                performanceService.ranking(2).stream()
                        .noneMatch(r -> Integer.valueOf(1).equals(r.getEmployeeId())));
    }

    @Test
    public void noRowsLostAndNothingUnattributed() throws Exception {
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement()) {
            assertEquals(6, count(st, "SELECT COUNT(*) FROM task"));
            assertEquals(4, count(st, "SELECT COUNT(*) FROM task_step"));
            assertEquals(3, count(st, "SELECT COUNT(*) FROM performance_record"));
            assertEquals(2, count(st, "SELECT COUNT(*) FROM sub_task"));
            for (String table : SPACE_TABLES) {
                assertEquals(table + " 不应留未归属行", 0,
                        count(st, "SELECT COUNT(*) FROM " + table + " WHERE space_id IS NULL"));
            }
        }
    }

    @Test
    public void restartMigrationIsIdempotent() throws Exception {
        ctx.close();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        assertEquals(Integer.valueOf(2), spaceOf("task", 102));
        assertEquals(Integer.valueOf(3), spaceOf("task", 103));
        assertEquals(Integer.valueOf(0), spaceOf("task", 104)); // 隔离归属重启后保持
        assertEquals(Integer.valueOf(2), spaceOf("task_step", 1));
        assertTrue("重启后归属不应变化", spaceOf("task", 102) == 2);
        assertFalse("不应出现新的未归属行", hasUnattributed());
    }

    private boolean hasUnattributed() throws Exception {
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement()) {
            for (String table : SPACE_TABLES) {
                if (count(st, "SELECT COUNT(*) FROM " + table + " WHERE space_id IS NULL") > 0) {
                    return true;
                }
            }
            return false;
        }
    }

    private Integer spaceOf(String table, int id) throws Exception {
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT space_id FROM " + table + " WHERE id = " + id)) {
            if (!rs.next()) {
                return null;
            }
            int v = rs.getInt(1);
            return rs.wasNull() ? null : v;
        }
    }

    private static int count(Statement st, String sql) throws Exception {
        try (ResultSet rs = st.executeQuery(sql)) {
            rs.next();
            return rs.getInt(1);
        }
    }

    /** 旧结构（空间隔离之前）：业务表均无 space_id 列 */
    private static final String[] OLD_SCHEMA = {
            "CREATE TABLE sys_user (id INTEGER PRIMARY KEY AUTOINCREMENT, username VARCHAR(50) NOT NULL UNIQUE,"
                    + " password VARCHAR(100) NOT NULL, real_name VARCHAR(50), role VARCHAR(20),"
                    + " account_type VARCHAR(20) DEFAULT 'OWNER', status VARCHAR(20) DEFAULT '启用',"
                    + " must_change_pwd INT DEFAULT 0, last_login_time DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE digital_employee (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(50) NOT NULL,"
                    + " role_type VARCHAR(20), skills VARCHAR(255), status VARCHAR(20) DEFAULT '空闲',"
                    + " base_model VARCHAR(100), vika_instance VARCHAR(100), total_tasks INT DEFAULT 0,"
                    + " avg_score DECIMAL(5,1) DEFAULT 0, create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE agent_config (id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id INT NOT NULL UNIQUE,"
                    + " system_prompt TEXT, tools VARCHAR(1000), memory_enabled INT DEFAULT 1,"
                    + " temperature DECIMAL(3,2) DEFAULT 0.70, max_tokens INT DEFAULT 2048,"
                    + " concurrency_limit INT DEFAULT 2, daily_task_limit INT DEFAULT 30,"
                    + " update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE agent_task_context (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT NOT NULL UNIQUE,"
                    + " employee_id INT NOT NULL, system_prompt TEXT, tools VARCHAR(1000), memory_enabled INT,"
                    + " temperature DECIMAL(3,2), max_tokens INT, concurrency_limit INT, daily_task_limit INT,"
                    + " dispatch_mode VARCHAR(20), history_context TEXT, execution_context TEXT,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE task (id INTEGER PRIMARY KEY AUTOINCREMENT, title VARCHAR(200) NOT NULL, content TEXT,"
                    + " priority VARCHAR(10) DEFAULT '中', status VARCHAR(20) DEFAULT '待派发', creator_id INT,"
                    + " assignee_id INT, required_skill VARCHAR(100), deliverable VARCHAR(500), deadline DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP, finish_time DATETIME, score DECIMAL(5,1),"
                    + " reject_count INT DEFAULT 0, transfer_count INT DEFAULT 0, vika_session_id VARCHAR(100))",
            "CREATE TABLE sub_task (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT NOT NULL,"
                    + " name VARCHAR(200) NOT NULL, done INTEGER DEFAULT 0, sort_no INT DEFAULT 0)",
            "CREATE TABLE task_step (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT NOT NULL,"
                    + " content VARCHAR(500) NOT NULL, source VARCHAR(20) DEFAULT '平台',"
                    + " step_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE task_comment (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT NOT NULL,"
                    + " author_name VARCHAR(50), content VARCHAR(1000) NOT NULL,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE performance_record (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT,"
                    + " employee_id INT NOT NULL, quality_score DECIMAL(5,1), efficiency_score DECIMAL(5,1),"
                    + " business_score DECIMAL(5,1), compliance_score DECIMAL(5,1), cost_score DECIMAL(5,1),"
                    + " total_score DECIMAL(5,1), create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE score_rule (id INTEGER PRIMARY KEY AUTOINCREMENT, weight_quality INT NOT NULL DEFAULT 35,"
                    + " weight_efficiency INT NOT NULL DEFAULT 20, weight_business INT NOT NULL DEFAULT 20,"
                    + " weight_compliance INT NOT NULL DEFAULT 15, weight_cost INT NOT NULL DEFAULT 10,"
                    + " formula VARCHAR(500) NOT NULL, update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE knowledge_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, title VARCHAR(200) NOT NULL,"
                    + " category VARCHAR(50), content TEXT, source_type VARCHAR(20) DEFAULT '手动',"
                    + " source_employee_id INT, source_task_id INT,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP,"
                    + " update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE scheduled_task (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(100) NOT NULL,"
                    + " cron_expr VARCHAR(100) NOT NULL, preset VARCHAR(20) DEFAULT 'CUSTOM',"
                    + " task_title VARCHAR(200) NOT NULL, task_content TEXT, required_skill VARCHAR(100),"
                    + " assignee_id INT, enabled INT DEFAULT 1, last_run_at DATETIME, next_run_at DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE scheduled_task_run (id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id INT NOT NULL,"
                    + " task_id INT, run_time DATETIME DEFAULT CURRENT_TIMESTAMP, result VARCHAR(500))"
    };

    private static final String[] FIXTURE = {
            "INSERT INTO sys_user (id, username, password, real_name, role, account_type, status) VALUES"
                    + " (1, 'admin', '123456', '种子主人', '管理员', 'OWNER', '启用'),"
                    + " (2, 'alice', 'pw123456', '爱丽丝', '成员', 'OWNER', '启用'),"
                    + " (3, 'bob', 'pw123456', '鲍勃', '成员', 'OWNER', '启用'),"
                    + " (4, 'opsadmin', '123456', '平台运营', '平台管理员', 'OPS_ADMIN', '启用')",
            "INSERT INTO digital_employee (id, name, role_type, skills, status) VALUES"
                    + " (1, '小新', '编码', 'Java', '空闲'),"
                    + " (9, '他人旧员工', '编码', 'Python', '空闲')",
            "INSERT INTO agent_config (id, employee_id, system_prompt) VALUES"
                    + " (1, 1, '种子配置'), (2, 9, '他人旧配置')",
            "INSERT INTO task (id, title, status, creator_id, assignee_id) VALUES"
                    + " (101, '种子主人创建的任务', '已完成', 1, 1),"
                    + " (102, '爱丽丝创建的任务', '执行中', 2, 1),"
                    + " (103, '鲍勃创建的任务', '执行中', 3, 1),"
                    + " (104, '无创建者的任务', '待派发', NULL, NULL),"
                    + " (105, '创建者账号不存在的任务', '待派发', 999, NULL),"
                    + " (106, '运营账号创建的任务', '待派发', 4, NULL)",
            "INSERT INTO sub_task (id, task_id, name) VALUES (1, 102, '子任务A'), (2, 103, '子任务B')",
            "INSERT INTO task_step (id, task_id, content) VALUES"
                    + " (1, 102, '爱丽丝任务步骤一'), (2, 102, '爱丽丝任务步骤二'),"
                    + " (3, 103, '鲍勃任务步骤'), (4, 9999, '孤儿步骤')",
            "INSERT INTO task_comment (id, task_id, author_name, content)"
                    + " VALUES (1, 102, '爱丽丝', '跨空间留言样本')",
            "INSERT INTO agent_task_context (id, task_id, employee_id) VALUES (1, 102, 1)",
            "INSERT INTO performance_record (id, task_id, employee_id, total_score) VALUES"
                    + " (1, 102, 1, 90), (2, NULL, 1, 80), (3, 103, 1, 70)",
            "INSERT INTO score_rule (id, formula) VALUES (1, 'quality*0.35+efficiency*0.20')",
            "INSERT INTO knowledge_entry (id, title, category, content) VALUES"
                    + " (1, '种子知识条目', '编码规范', '种子内容'),"
                    + " (9, '他人旧知识条目', '复盘经验', '他人内容')",
            "INSERT INTO scheduled_task (id, name, cron_expr, task_title) VALUES"
                    + " (1, '种子定时任务', '0 0 9 * * *', '定时生成标题'),"
                    + " (9, '他人旧定时任务', '0 0 10 * * *', '他人定时标题')",
            "INSERT INTO scheduled_task_run (id, schedule_id, task_id, result) VALUES"
                    + " (1, 1, 102, '已生成任务'), (2, 9, NULL, '他人执行记录')"
    };
}
