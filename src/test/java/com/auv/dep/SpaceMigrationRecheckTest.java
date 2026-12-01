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

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * 旧版迁移存量复核测试（PR #67 第二轮 CR）：
 * 构造一个已被 v1 迁移处理过的数据库——业务表已有 space_id 列，未知归属数据
 * 被 v1 无条件赋给种子空间（space_id=1），且没有 space_migration_version 标记。
 * 经真实启动流程验证 v2 迁移的复核行为：
 * 1. 有证据的归属保持不变（creator 证据、种子指纹、父子跟随关系成立的行不动）；
 * 2. v1 兜底赋给种子空间但无证据的行（无创建者任务、孤儿步骤、无 task 绩效、
 *    指纹外员工/知识）转入隔离空间（space_id=0），并以 legacy_recheck 等依据记入清单；
 * 3. 版本号落为 2，重启后不再复核、归属与清单行数稳定（幂等）。
 */
public class SpaceMigrationRecheckTest {

    @ClassRule
    public static final TemporaryFolder databaseDir = TemporaryFolder.builder().assureDeletion().build();

    private static ClassPathXmlApplicationContext ctx;
    private static File dbFile;

    @BeforeClass
    public static void buildV1MigratedDatabase() throws Exception {
        dbFile = new File(databaseDir.getRoot(), "smoke.db");
        Class.forName("org.sqlite.JDBC");
        try (Connection conn = DriverManager.getConnection("jdbc:sqlite:" + dbFile.getAbsolutePath());
             Statement st = conn.createStatement()) {
            for (String ddl : V1_SCHEMA) {
                st.execute(ddl);
            }
            for (String dml : V1_FIXTURE) {
                st.execute(dml);
            }
        }
        ctx = SmokeTestContext.open(databaseDir.getRoot());
    }

    @AfterClass
    public static void close() {
        if (ctx != null) {
            ctx.close();
        }
    }

    @Test
    public void evidencedAttributionSurvivesRecheck() throws Exception {
        assertEquals(Integer.valueOf(1), spaceOf("task", 101)); // creator=种子 OWNER
        assertEquals(Integer.valueOf(2), spaceOf("task", 102)); // creator=alice
        assertEquals(Integer.valueOf(2), spaceOf("task_step", 1)); // 跟随任务 102
        assertEquals(Integer.valueOf(2), spaceOf("performance_record", 1)); // 跟随任务 102
        assertEquals(Integer.valueOf(0), spaceOf("digital_employee", 1)); // 主键不能证明归属
        assertEquals(Integer.valueOf(2), spaceOf("digital_employee", 2)); // 保留已归属其他 OWNER 的记录
        assertEquals(Integer.valueOf(0), spaceOf("knowledge_entry", 1)); // 种子指纹
        assertEquals(Integer.valueOf(0), spaceOf("agent_config", 1)); // 跟随员工 1
    }

    @Test
    public void v1FallbackAssignmentsAreQuarantined() throws Exception {
        assertEquals(Integer.valueOf(0), spaceOf("task", 104)); // 无创建者，v1 曾兜底给种子
        assertEquals(Integer.valueOf(0), spaceOf("task_step", 2)); // 跟随任务 104 进隔离
        assertEquals(Integer.valueOf(0), spaceOf("task_step", 3)); // 孤儿步骤，v1 曾兜底给种子
        assertEquals(Integer.valueOf(0), spaceOf("performance_record", 2)); // 无 task，v1 曾兜底给种子
        assertEquals(Integer.valueOf(0), spaceOf("digital_employee", 9)); // 指纹外员工，v1 曾全表给种子
        assertEquals(Integer.valueOf(0), spaceOf("knowledge_entry", 9)); // 指纹外知识，v1 曾全表给种子
        assertEquals(Integer.valueOf(0), spaceOf("agent_config", 2)); // 跟随被隔离的员工 9
    }

    @Test
    public void recheckLeavesAuditTrailAndVersionMarker() throws Exception {
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement()) {
            assertTrue("复核转隔离应以 legacy_recheck 记入清单",
                    count(st, "SELECT COUNT(*) FROM space_attribution_log"
                            + " WHERE basis = 'legacy_recheck' AND to_space_id = 0") >= 2);
            assertTrue("复核应留痕 from_space_id=1 的纠正记录",
                    count(st, "SELECT COUNT(*) FROM space_attribution_log"
                            + " WHERE from_space_id = 1 AND to_space_id = 0") >= 5);
            assertEquals(3, count(st, "SELECT CAST(config_value AS INT) FROM sys_config"
                    + " WHERE config_key = 'space_migration_version'"));
        }
    }

    @Test
    public void restartDoesNotRecheckAgain() throws Exception {
        int logRowsBefore;
        DataSource ds = ctx.getBean(DataSource.class);
        try (Connection conn = ds.getConnection(); Statement st = conn.createStatement()) {
            logRowsBefore = count(st, "SELECT COUNT(*) FROM space_attribution_log");
        }
        ctx.close();
        ctx = SmokeTestContext.open(databaseDir.getRoot());
        assertEquals(Integer.valueOf(0), spaceOf("task", 104));
        assertEquals(Integer.valueOf(1), spaceOf("task", 101));
        DataSource ds2 = ctx.getBean(DataSource.class);
        try (Connection conn = ds2.getConnection(); Statement st = conn.createStatement()) {
            assertEquals("版本号达 3 后重启不应再产生新的归属变更",
                    logRowsBefore, count(st, "SELECT COUNT(*) FROM space_attribution_log"));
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

    /** v1 迁移后的结构：业务表已有 space_id 列，无归属清单表、无版本标记 */
    private static final String[] V1_SCHEMA = {
            "CREATE TABLE sys_user (id INTEGER PRIMARY KEY AUTOINCREMENT, username VARCHAR(50) NOT NULL UNIQUE,"
                    + " password VARCHAR(100) NOT NULL, real_name VARCHAR(50), role VARCHAR(20),"
                    + " account_type VARCHAR(20) DEFAULT 'OWNER', status VARCHAR(20) DEFAULT '启用',"
                    + " must_change_pwd INT DEFAULT 0, last_login_time DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE digital_employee (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " name VARCHAR(50) NOT NULL, role_type VARCHAR(20), skills VARCHAR(255),"
                    + " status VARCHAR(20) DEFAULT '空闲', base_model VARCHAR(100), vika_instance VARCHAR(100),"
                    + " total_tasks INT DEFAULT 0, avg_score DECIMAL(5,1) DEFAULT 0,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE agent_config (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " employee_id INT NOT NULL UNIQUE, system_prompt TEXT, tools VARCHAR(1000),"
                    + " memory_enabled INT DEFAULT 1, temperature DECIMAL(3,2) DEFAULT 0.70,"
                    + " max_tokens INT DEFAULT 2048, concurrency_limit INT DEFAULT 2,"
                    + " daily_task_limit INT DEFAULT 30, update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE agent_task_context (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " task_id INT NOT NULL UNIQUE, employee_id INT NOT NULL, system_prompt TEXT,"
                    + " tools VARCHAR(1000), memory_enabled INT, temperature DECIMAL(3,2), max_tokens INT,"
                    + " concurrency_limit INT, daily_task_limit INT, dispatch_mode VARCHAR(20),"
                    + " history_context TEXT, execution_context TEXT,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE task (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " title VARCHAR(200) NOT NULL, content TEXT, priority VARCHAR(10) DEFAULT '中',"
                    + " status VARCHAR(20) DEFAULT '待派发', creator_id INT, assignee_id INT,"
                    + " required_skill VARCHAR(100), deliverable VARCHAR(500), deadline DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP, finish_time DATETIME,"
                    + " score DECIMAL(5,1), reject_count INT DEFAULT 0, transfer_count INT DEFAULT 0,"
                    + " vika_session_id VARCHAR(100))",
            "CREATE TABLE sub_task (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " task_id INT NOT NULL, name VARCHAR(200) NOT NULL,"
                    + " done INTEGER DEFAULT 0, sort_no INT DEFAULT 0)",
            "CREATE TABLE task_step (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " task_id INT NOT NULL, content VARCHAR(500) NOT NULL,"
                    + " source VARCHAR(20) DEFAULT '平台', step_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE task_comment (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " task_id INT NOT NULL, author_name VARCHAR(50), content VARCHAR(1000) NOT NULL,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE performance_record (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " task_id INT, employee_id INT NOT NULL, quality_score DECIMAL(5,1),"
                    + " efficiency_score DECIMAL(5,1), business_score DECIMAL(5,1),"
                    + " compliance_score DECIMAL(5,1), cost_score DECIMAL(5,1), total_score DECIMAL(5,1),"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE score_rule (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " weight_quality INT NOT NULL DEFAULT 35, weight_efficiency INT NOT NULL DEFAULT 20,"
                    + " weight_business INT NOT NULL DEFAULT 20, weight_compliance INT NOT NULL DEFAULT 15,"
                    + " weight_cost INT NOT NULL DEFAULT 10, formula VARCHAR(500) NOT NULL,"
                    + " update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE sys_config (config_key VARCHAR(50) PRIMARY KEY, config_value VARCHAR(200),"
                    + " update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE knowledge_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " title VARCHAR(200) NOT NULL, category VARCHAR(50), content TEXT,"
                    + " source_type VARCHAR(20) DEFAULT '手动', source_employee_id INT, source_task_id INT,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP,"
                    + " update_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE scheduled_task (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " name VARCHAR(100) NOT NULL, cron_expr VARCHAR(100) NOT NULL,"
                    + " preset VARCHAR(20) DEFAULT 'CUSTOM', task_title VARCHAR(200) NOT NULL,"
                    + " task_content TEXT, required_skill VARCHAR(100), assignee_id INT,"
                    + " enabled INT DEFAULT 1, last_run_at DATETIME, next_run_at DATETIME,"
                    + " create_time DATETIME DEFAULT CURRENT_TIMESTAMP)",
            "CREATE TABLE scheduled_task_run (id INTEGER PRIMARY KEY AUTOINCREMENT, space_id INT,"
                    + " schedule_id INT NOT NULL, task_id INT,"
                    + " run_time DATETIME DEFAULT CURRENT_TIMESTAMP, result VARCHAR(500))"
    };

    /** v1 迁移后的数据状态：未知归属一律 space_id=1（种子空间），无版本标记行 */
    private static final String[] V1_FIXTURE = {
            "INSERT INTO sys_user (id, username, password, real_name, role, account_type, status) VALUES"
                    + " (1, 'admin', '123456', '种子主人', '管理员', 'OWNER', '启用'),"
                    + " (2, 'alice', 'pw123456', '爱丽丝', '成员', 'OWNER', '启用'),"
                    + " (4, 'opsadmin', '123456', '平台运营', '平台管理员', 'OPS_ADMIN', '启用')",
            "INSERT INTO digital_employee (id, space_id, name, role_type, skills, status) VALUES"
                    + " (1, 1, '小新', '编码', 'Java', '空闲'),"
                    + " (9, 1, '他人旧员工', '编码', 'Python', '空闲'),"
                    + " (2, 2, '爱丽丝已归属员工', '编码', 'Java', '空闲')",
            "INSERT INTO agent_config (id, space_id, employee_id, system_prompt) VALUES"
                    + " (1, 1, 1, '种子配置'), (2, 1, 9, '他人旧配置')",
            "INSERT INTO task (id, space_id, title, status, creator_id, assignee_id) VALUES"
                    + " (101, 1, '种子主人创建的任务', '已完成', 1, 1),"
                    + " (102, 2, '爱丽丝创建的任务', '执行中', 2, 1),"
                    + " (104, 1, '无创建者的任务', '待派发', NULL, NULL)",
            "INSERT INTO task_step (id, space_id, task_id, content) VALUES"
                    + " (1, 2, 102, '爱丽丝任务步骤'),"
                    + " (2, 1, 104, '无创建者任务步骤'),"
                    + " (3, 1, 9999, '孤儿步骤')",
            "INSERT INTO performance_record (id, space_id, task_id, employee_id, total_score) VALUES"
                    + " (1, 2, 102, 1, 90), (2, 1, NULL, 1, 80)",
            "INSERT INTO score_rule (id, space_id, formula) VALUES (1, 1, 'quality*0.35+efficiency*0.20')",
            "INSERT INTO knowledge_entry (id, space_id, title, category, content) VALUES"
                    + " (1, 1, '种子知识条目', '编码规范', '种子内容'),"
                    + " (9, 1, '他人旧知识条目', '复盘经验', '他人内容')",
            "INSERT INTO scheduled_task (id, space_id, name, cron_expr, task_title)"
                    + " VALUES (1, 1, '种子定时任务', '0 0 9 * * *', '定时生成标题')",
            "INSERT INTO scheduled_task_run (id, space_id, schedule_id, task_id, result)"
                    + " VALUES (1, 1, 1, 102, '已生成任务')"
    };
}
