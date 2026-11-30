package com.auv.dep.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.ResultSet;

/**
 * SQLite 数据库自举初始化（Issue #12）。
 *
 * 应用启动时执行（数据目录由 DataDirectoryCreator 在数据源初始化前建好）：
 * 检查 sys_user 表是否存在：不存在才依次执行 classpath:sql/schema.sql 与
 *    classpath:sql/seed.sql 建表灌种子；已存在则整步跳过。
 *
 * 因此首次启动自动成库，重复启动不重复灌数据、不冲突。
 */
public class DatabaseInitializer implements InitializingBean {

    private static final Logger log = LoggerFactory.getLogger(DatabaseInitializer.class);

    private DataSource dataSource;
    private String jdbcUrl;

    public void setDataSource(DataSource dataSource) {
        this.dataSource = dataSource;
    }

    public void setJdbcUrl(String jdbcUrl) {
        this.jdbcUrl = jdbcUrl;
    }

    @Override
    public void afterPropertiesSet() throws Exception {
        if (tableExists("sys_user")) {
            log.info("SQLite 数据文件已存在且已初始化，跳过建表与种子导入");
        } else {
            ResourceDatabasePopulator populator = new ResourceDatabasePopulator();
            populator.setSqlScriptEncoding("UTF-8");
            populator.addScript(new ClassPathResource("sql/schema.sql"));
            populator.addScript(new ClassPathResource("sql/seed.sql"));
            populator.execute(dataSource);
            log.info("SQLite 首次启动初始化完成：已建表并导入种子数据");
        }
        ensureColumns();
        ensureAgentTables();
        ensureOpsAdmin();
        ensureOpsTables();
        ensureScheduleTables();
        ensureKnowledgeTable();
        ensureSpaceIsolation();
    }

    /** 需带空间归属的业务表（Issue #64） */
    private static final String[] SPACE_TABLES = {
            "digital_employee", "agent_config", "agent_task_context", "task", "sub_task",
            "task_step", "task_comment", "performance_record", "score_rule",
            "knowledge_entry", "scheduled_task", "scheduled_task_run"
    };

    /**
     * 个人空间隔离存量迁移（Issue #64）：为全部业务表补 space_id 列（空间标识 = 空间主人
     * sys_user.id，#29 定稿一账号一空间），并把存量未归属数据回填给最早的 OWNER 账号
     * （旧版本为单空间模型，全部业务数据本就属于种子空间）。幂等：列已存在跳过，
     * space_id 已回填的行不再改动；无任何 OWNER 时跳过回填。
     */
    private void ensureSpaceIsolation() throws Exception {
        for (String table : SPACE_TABLES) {
            ensureColumn(table, "space_id", "INT");
        }
        Integer seedOwnerId = null;
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(
                     "SELECT MIN(id) FROM sys_user WHERE account_type = 'OWNER'")) {
            if (rs.next()) {
                seedOwnerId = rs.getInt(1);
                if (rs.wasNull()) {
                    seedOwnerId = null;
                }
            }
        }
        if (seedOwnerId == null) {
            return;
        }
        int filled = 0;
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            for (String table : SPACE_TABLES) {
                filled += st.executeUpdate(
                        "UPDATE " + table + " SET space_id = " + seedOwnerId + " WHERE space_id IS NULL");
            }
        }
        if (filled > 0) {
            log.info("存量库迁移：已为 {} 行未归属业务数据回填种子空间（OWNER #{})", filled, seedOwnerId);
        }
    }

    /**
     * 运营控制台存量迁移（Issue #30 扩版）：补 sys_user.must_change_pwd 列，
     * 补建 sys_config / ops_audit_log / job_run_log 三表，并保证开放注册开关有默认行（默认开启）。
     */
    private void ensureOpsTables() throws Exception {
        ensureColumn("sys_user", "must_change_pwd", "INT DEFAULT 0");
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS sys_config ("
                    + "config_key VARCHAR(50) PRIMARY KEY, config_value VARCHAR(200),"
                    + "update_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("CREATE TABLE IF NOT EXISTS ops_audit_log ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, operator VARCHAR(50) NOT NULL,"
                    + "action VARCHAR(50) NOT NULL, target VARCHAR(100), result VARCHAR(200),"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("CREATE TABLE IF NOT EXISTS job_run_log ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, job_name VARCHAR(100) NOT NULL,"
                    + "result VARCHAR(20), summary VARCHAR(500),"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("INSERT OR IGNORE INTO sys_config (config_key, config_value)"
                    + " VALUES ('registration_open', 'true')");
        }
    }

    /**
     * 运营账号存量迁移（Issue #30）：老数据文件补 sys_user 账号类型/状态/最近登录三列后，
     * 若平台运营管理员账号不存在则补种 opsadmin/123456（演示密码，上线须改）；
     * 已存在则不动，避免覆盖用户改过的密码。
     */
    private void ensureOpsAdmin() throws Exception {
        ensureColumn("sys_user", "account_type", "VARCHAR(20) DEFAULT 'OWNER'");
        ensureColumn("sys_user", "status", "VARCHAR(20) DEFAULT '启用'");
        ensureColumn("sys_user", "last_login_time", "DATETIME");
        try (Connection conn = dataSource.getConnection();
             java.sql.PreparedStatement check = conn.prepareStatement(
                     "SELECT COUNT(*) FROM sys_user WHERE username = 'opsadmin'");
             ResultSet rs = check.executeQuery()) {
            rs.next();
            if (rs.getInt(1) == 0) {
                try (java.sql.Statement st = conn.createStatement()) {
                    st.execute("INSERT INTO sys_user (username, password, real_name, role, account_type, status)"
                            + " VALUES ('opsadmin', '123456', '平台运营', '平台管理员', 'OPS_ADMIN', '启用')");
                }
                log.info("存量库迁移：已补种平台运营管理员账号 opsadmin（演示密码，上线须改）");
            }
        }
    }

    /**
     * 存量库结构迁移（Issue #14）：新版本新增的列在老数据文件上自动补齐，
     * 已存在则跳过。新增列：digital_employee.vika_instance、task.vika_session_id、task_step.source。
     */
    private void ensureColumns() throws Exception {
        ensureColumn("digital_employee", "vika_instance", "VARCHAR(100)");
        ensureColumn("task", "vika_session_id", "VARCHAR(100)");
        ensureColumn("task_step", "source", "VARCHAR(20) DEFAULT '平台'");
    }

    /**
     * 智能体管理存量迁移（Issue #24）：老数据文件没有 agent_config / agent_task_context 两表时补建，
     * 并为缺配置的已有员工按岗位回填默认配置（与 AgentDefaults 同一口径）；
     * 同时把员工状态里的历史手填值「忙碌」归一为启用基线（展示状态已改由任务推导）。
     */
    private void ensureAgentTables() throws Exception {
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS agent_config ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id INT NOT NULL UNIQUE,"
                    + "system_prompt TEXT, tools VARCHAR(1000), memory_enabled INT DEFAULT 1,"
                    + "temperature DECIMAL(3,2) DEFAULT 0.70, max_tokens INT DEFAULT 2048,"
                    + "concurrency_limit INT DEFAULT 2, daily_task_limit INT DEFAULT 30,"
                    + "update_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("CREATE TABLE IF NOT EXISTS agent_task_context ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INT NOT NULL UNIQUE,"
                    + "employee_id INT NOT NULL, system_prompt TEXT, tools VARCHAR(1000),"
                    + "memory_enabled INT, temperature DECIMAL(3,2), max_tokens INT,"
                    + "concurrency_limit INT, daily_task_limit INT, dispatch_mode VARCHAR(20),"
                    + "history_context TEXT, execution_context TEXT,"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("UPDATE digital_employee SET status = '空闲' WHERE status = '忙碌'");
        }
        // 回填缺配置员工（默认配置的单一口径在 AgentDefaults）
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT id, name, role_type FROM digital_employee "
                     + "WHERE id NOT IN (SELECT employee_id FROM agent_config)");
             java.sql.PreparedStatement ps = conn.prepareStatement(
                     "INSERT INTO agent_config (employee_id, system_prompt, tools, memory_enabled,"
                     + " temperature, max_tokens, concurrency_limit, daily_task_limit)"
                     + " VALUES (?, ?, ?, ?, ?, ?, ?, ?)")) {
            int filled = 0;
            while (rs.next()) {
                com.auv.dep.entity.DigitalEmployee stub = new com.auv.dep.entity.DigitalEmployee();
                stub.setId(rs.getInt("id"));
                stub.setName(rs.getString("name"));
                stub.setRoleType(rs.getString("role_type"));
                com.auv.dep.entity.AgentConfig def =
                        com.auv.dep.service.AgentDefaults.defaultFor(stub);
                ps.setInt(1, def.getEmployeeId());
                ps.setString(2, def.getSystemPrompt());
                ps.setString(3, def.getTools());
                ps.setInt(4, Boolean.TRUE.equals(def.getMemoryEnabled()) ? 1 : 0);
                ps.setDouble(5, def.getTemperature());
                ps.setInt(6, def.getMaxTokens());
                ps.setInt(7, def.getConcurrencyLimit());
                ps.setInt(8, def.getDailyTaskLimit());
                ps.executeUpdate();
                filled++;
            }
            if (filled > 0) {
                log.info("存量库迁移：已为 {} 名员工回填智能体默认配置", filled);
            }
        }
    }


    /** 定时任务存量迁移（总纲 #32 PR-B）：老数据文件补建 scheduled_task / scheduled_task_run 两表 */
    private void ensureScheduleTables() throws Exception {
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS scheduled_task ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(100) NOT NULL,"
                    + "cron_expr VARCHAR(100) NOT NULL, preset VARCHAR(20) DEFAULT 'CUSTOM',"
                    + "task_title VARCHAR(200) NOT NULL, task_content TEXT, required_skill VARCHAR(100),"
                    + "assignee_id INT, enabled INT DEFAULT 1, last_run_at DATETIME, next_run_at DATETIME,"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
            st.execute("CREATE TABLE IF NOT EXISTS scheduled_task_run ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_id INT NOT NULL, task_id INT,"
                    + "run_time DATETIME DEFAULT CURRENT_TIMESTAMP, result VARCHAR(500))");
        }
    }


    /** 知识库存量迁移（总纲 #32 PR-C）：老数据文件补建 knowledge_entry 表 */
    private void ensureKnowledgeTable() throws Exception {
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS knowledge_entry ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, title VARCHAR(200) NOT NULL,"
                    + "category VARCHAR(50), content TEXT, source_type VARCHAR(20) DEFAULT '手动',"
                    + "source_employee_id INT, source_task_id INT,"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP,"
                    + "update_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
        }
    }

    private void ensureColumn(String table, String column, String ddlType) throws Exception {
        try (Connection conn = dataSource.getConnection()) {
            DatabaseMetaData meta = conn.getMetaData();
            boolean exists = false;
            try (ResultSet rs = meta.getColumns(null, null, table, column)) {
                exists = rs.next();
            }
            if (!exists) {
                try (java.sql.Statement st = conn.createStatement()) {
                    st.execute("ALTER TABLE " + table + " ADD COLUMN " + column + " " + ddlType);
                }
                log.info("存量库迁移：已为 {} 补列 {}", table, column);
            }
        }
    }

    private boolean tableExists(String table) throws Exception {
        try (Connection conn = dataSource.getConnection()) {
            DatabaseMetaData meta = conn.getMetaData();
            try (ResultSet rs = meta.getTables(null, null, table, new String[]{"TABLE"})) {
                return rs.next();
            }
        }
    }
}
