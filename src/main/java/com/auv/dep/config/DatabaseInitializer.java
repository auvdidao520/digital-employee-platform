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
        boolean freshDatabase = !tableExists("sys_user");
        if (!freshDatabase) {
            // Snapshot BEFORE any legacy schema or data change; VACUUM INTO includes WAL contents.
            if (needsSpaceMigration()) backupDatabaseFileOnce();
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
        ResourceDatabasePopulator chatMigration = new ResourceDatabasePopulator();
        chatMigration.setSqlScriptEncoding("UTF-8");
        chatMigration.addScript(new ClassPathResource("sql/leader-chat.sql"));
        chatMigration.execute(dataSource);
        ensureColumn("native_vika_order", "request_id", "TEXT");
        ensureColumn("native_vika_order", "event_key", "TEXT");
        ensureColumn("native_vika_order", "binding_id", "TEXT");
        ensureColumn("native_vika_order", "payload_title", "TEXT");
        ensureColumn("native_vika_order", "payload_text", "TEXT");
        ensureColumn("native_vika_order", "request_priority", "TEXT");
        ensureColumn("native_vika_order", "request_skill", "TEXT");
        ensureColumn("native_vika_order", "next_poll_at", "INTEGER NOT NULL DEFAULT 0");
        ensureColumn("native_vika_order", "observation", "TEXT");
        ensureColumn("native_vika_order", "confirmation", "TEXT");
        try (Connection conn = dataSource.getConnection(); java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE UNIQUE INDEX IF NOT EXISTS native_request_unique ON native_vika_order(request_id)");
            st.execute("CREATE UNIQUE INDEX IF NOT EXISTS native_event_unique ON native_vika_order(event_key)");
            // Legacy rows have no generation/event proof. Freeze, never reconstruct their IDs.
            st.execute("UPDATE task SET status='待核对' WHERE status<>'已完成' AND id IN"
                    + " (SELECT platform_task_id FROM native_vika_order WHERE event_key IS NULL)");
            st.execute("UPDATE native_vika_order SET stage='reconciliation-required',finished=1 WHERE event_key IS NULL"
                    + " AND platform_task_id IN (SELECT id FROM task WHERE status<>'已完成')");
        }
        ensureSpaceIsolation(freshDatabase);
        // 回填按 task_step.space_id = task.space_id 对齐，须等空间隔离迁移补列并归属后再跑，
        // 否则无 space_id 的旧库在此直接报 no such column（SpaceMigrationTest 形态）。
        ensureSubmitTimeColumn();
        ensureAssignmentHistory();
        ensurePasswordHashes();
    }

    private void ensureAssignmentHistory() throws Exception {
        ResourceDatabasePopulator migration = new ResourceDatabasePopulator();
        migration.setSqlScriptEncoding("UTF-8");
        migration.setSeparator("@@"); // The SQLite trigger body contains a semicolon.
        migration.addScript(new ClassPathResource("sql/agent-assignment-history.sql"));
        migration.execute(dataSource);
    }

    /**
     * 密码哈希存量迁移（Issue #47；PR #76 CR 修订）：把 sys_user 中仍为明文的 password 行
     * 原地升级为 PBKDF2 哈希（原口令不变、仍可登录）。
     * 识别口径：PasswordHasher.isHashed 的严格格式判定——以 pbkdf2$ 开头但格式不合法的
     * 存量值同样按明文升级，不会被锁死。
     * 并发口径：本迁移在 Spring 上下文刷新阶段、Web 流量放行之前执行，属独占启动窗口；
     * 同时更新语句带 CAS 条件（WHERE id AND password=旧值）作双保险——若存储值在读取后
     * 已被改动，该行跳过不覆盖，留待登录路径的透明升级处理。幂等：全部已哈希时零更新。
     * 放在其余补种之后执行，覆盖 ensureOpsAdmin 补种的行。
     */
    private void ensurePasswordHashes() throws Exception {
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery("SELECT id, password FROM sys_user");
             java.sql.PreparedStatement ps = conn.prepareStatement(
                     "UPDATE sys_user SET password = ? WHERE id = ? AND password = ?")) {
            int upgraded = 0;
            while (rs.next()) {
                String stored = rs.getString("password");
                if (stored != null && !com.auv.dep.common.PasswordHasher.isHashed(stored)) {
                    ps.setString(1, com.auv.dep.common.PasswordHasher.hash(stored));
                    ps.setInt(2, rs.getInt("id"));
                    ps.setString(3, stored);
                    upgraded += ps.executeUpdate();
                }
            }
            if (upgraded > 0) {
                log.info("存量库迁移：已将 {} 个账号的明文密码升级为 PBKDF2 哈希", upgraded);
            }
        }
    }

    /** 需带空间归属的业务表（Issue #64） */
    private static final String[] SPACE_TABLES = {
            "digital_employee", "agent_config", "agent_task_context", "task", "sub_task",
            "task_step", "task_comment", "performance_record", "score_rule",
            "knowledge_entry", "scheduled_task", "scheduled_task_run"
    };

    /** 跟随父任务归属的子数据表（均带 task_id） */
    private static final String[] TASK_CHILD_TABLES = {
            "sub_task", "task_step", "task_comment", "agent_task_context"
    };

    /**
     * 隔离空间保留标识（Issue #64 / PR #67 第二轮 CR）：不对应任何 sys_user，
     * 归到此标识的数据对全部真实空间不可见（各业务查询与运营聚合都按真实
     * OWNER 的 space_id 过滤），处于「待人工认领」状态。认领路径：核对
     * space_attribution_log 清单后由运维按行 UPDATE space_id 并补记清单，
     * 本期不提供认领 UI。
     */
    static final int QUARANTINE_SPACE_ID = 0;

    /** v3 removes the unreliable seed primary-key heuristic. */
    private static final String SPACE_MIGRATION_VERSION_KEY = "space_migration_version";
    private static final int SPACE_MIGRATION_VERSION = 3;

    private boolean needsSpaceMigration() throws Exception {
        if (!tableExists("sys_config")) return true;
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            return readSpaceMigrationVersion(st) < SPACE_MIGRATION_VERSION;
        }
    }

    /**
     * Fresh seed data has explicit space_id at insertion. Legacy rows cannot
     * establish provenance merely by matching a seed primary key. Preserve
     * explicit non-seed OWNER bindings from prior scoped writes; quarantine
     * NULL and old seed fallback bindings in root tables for manual review.
     * Task and child attribution uses creator and parent evidence, not seed IDs.
     */
    private void ensureSpaceIsolation(boolean freshDatabase) throws Exception {
        for (String table : SPACE_TABLES) {
            ensureColumn(table, "space_id", "INT");
        }
        ensureAttributionLogTable();
        try (Connection conn = dataSource.getConnection()) {
            boolean oldAutoCommit = conn.getAutoCommit();
            conn.setAutoCommit(false);
            try (java.sql.Statement st = conn.createStatement()) {
                logSpaceInventory(st);
                Integer seedOwnerId = null;
                try (ResultSet rs = st.executeQuery(
                        "SELECT MIN(id) FROM sys_user WHERE account_type = 'OWNER'")) {
                    if (rs.next()) {
                        seedOwnerId = rs.getInt(1);
                        if (rs.wasNull()) {
                            seedOwnerId = null;
                        }
                    }
                }
                if (seedOwnerId == null) {
                    throw new IllegalStateException("无 OWNER，不能安全迁移空间归属");
                }
                boolean recheck = !freshDatabase && readSpaceMigrationVersion(st) < SPACE_MIGRATION_VERSION;
                int changed = 0;
                changed += attributeTasksByCreator(conn, recheck);
                changed += attributeTaskChildren(conn, recheck);
                changed += attributePerformanceRecords(conn, recheck);
                changed += attributeUnknownRootTables(conn, seedOwnerId, recheck);
                changed += attributeAgentConfigs(conn, recheck);
                changed += attributeScheduleRuns(conn, recheck);
                int remaining = countUnattributed(st);
                if (remaining > 0) {
                    throw new IllegalStateException(
                            "空间迁移后仍有 " + remaining + " 行未归属，整体回滚");
                }
                st.execute("INSERT OR REPLACE INTO sys_config (config_key, config_value)"
                        + " VALUES ('" + SPACE_MIGRATION_VERSION_KEY + "', '"
                        + SPACE_MIGRATION_VERSION + "')");
                conn.commit();
                if (changed > 0) {
                    log.info("存量库空间迁移完成：共归属/复核 {} 行（证据归属与隔离清单见"
                            + " space_attribution_log，种子空间 OWNER #{}，隔离空间 #{})",
                            changed, seedOwnerId, QUARANTINE_SPACE_ID);
                }
            } catch (Exception e) {
                conn.rollback();
                throw e;
            } finally {
                conn.setAutoCommit(oldAutoCommit);
            }
        }
    }

    /** task 按 creator_id 归属：现存 OWNER 创建者是唯一可认定证据，其余隔离 */
    private int attributeTasksByCreator(Connection conn, boolean recheck) throws Exception {
        int changed = 0;
        java.util.List<Integer> ownerIds = new java.util.ArrayList<>();
        try (java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(
                     "SELECT id FROM sys_user WHERE account_type = 'OWNER'")) {
            while (rs.next()) {
                ownerIds.add(rs.getInt(1));
            }
        }
        for (Integer ownerId : ownerIds) {
            changed += applyAttribution(conn, "task",
                    "SELECT id, space_id FROM task WHERE creator_id = " + ownerId
                            + " AND (space_id IS NULL"
                            + (recheck ? " OR space_id <> " + ownerId : "") + ")",
                    ownerId, "creator");
        }
        String ownerList = joinIds(ownerIds);
        changed += applyAttribution(conn, "task",
                "SELECT id, space_id FROM task WHERE (creator_id IS NULL OR creator_id NOT IN ("
                        + ownerList + ")) AND (space_id IS NULL"
                        + (recheck ? " OR space_id <> " + QUARANTINE_SPACE_ID : "") + ")",
                QUARANTINE_SPACE_ID, "quarantine");
        return changed;
    }

    /** 任务子数据跟随父任务；父任务不存在的孤儿行隔离 */
    private int attributeTaskChildren(Connection conn, boolean recheck) throws Exception {
        int changed = 0;
        for (String child : TASK_CHILD_TABLES) {
            changed += followParent(conn, child, "task", "task_id", "parent_task", recheck);
            changed += applyAttribution(conn, child,
                    "SELECT id, space_id FROM " + child + " WHERE task_id NOT IN"
                            + " (SELECT id FROM task) AND (space_id IS NULL"
                            + (recheck ? " OR space_id <> " + QUARANTINE_SPACE_ID : "") + ")",
                    QUARANTINE_SPACE_ID, "quarantine");
        }
        return changed;
    }

    /** 绩效记录：有父任务的跟随父任务；无 task 或父任务不存在的无证据，隔离 */
    private int attributePerformanceRecords(Connection conn, boolean recheck) throws Exception {
        int changed = followParent(conn, "performance_record", "task", "task_id",
                "parent_task", recheck);
        changed += applyAttribution(conn, "performance_record",
                "SELECT id, space_id FROM performance_record WHERE (task_id IS NULL"
                        + " OR task_id NOT IN (SELECT id FROM task)) AND (space_id IS NULL"
                        + (recheck ? " OR space_id <> " + QUARANTINE_SPACE_ID : "") + ")",
                QUARANTINE_SPACE_ID, "quarantine");
        return changed;
    }

    /** Never infer historical data ownership from primary-key values. */
    private int attributeUnknownRootTables(Connection conn, int seedOwnerId,
                                           boolean recheck) throws Exception {
        int changed = 0;
        for (String table : new String[]{"digital_employee", "knowledge_entry", "scheduled_task", "score_rule"}) {
            changed += applyAttribution(conn, table,
                    "SELECT id, space_id FROM " + table + " WHERE space_id IS NULL"
                        + (recheck ? " OR space_id = " + seedOwnerId
                            + " OR (space_id <> 0 AND space_id NOT IN"
                            + " (SELECT id FROM sys_user WHERE account_type = 'OWNER'))" : ""),
                    QUARANTINE_SPACE_ID, recheck ? "legacy_recheck" : "quarantine");
        }
        return changed;
    }

    /** 智能体配置跟随其员工的空间；员工不存在的配置行隔离 */
    private int attributeAgentConfigs(Connection conn, boolean recheck) throws Exception {
        int changed = followParent(conn, "agent_config", "digital_employee", "employee_id",
                "parent_employee", recheck);
        changed += applyAttribution(conn, "agent_config",
                "SELECT id, space_id FROM agent_config WHERE employee_id NOT IN"
                        + " (SELECT id FROM digital_employee) AND (space_id IS NULL"
                        + (recheck ? " OR space_id <> " + QUARANTINE_SPACE_ID : "") + ")",
                QUARANTINE_SPACE_ID, "quarantine");
        return changed;
    }

    /** 定时任务运行记录跟随其定时任务；定时任务不存在的隔离 */
    private int attributeScheduleRuns(Connection conn, boolean recheck) throws Exception {
        int changed = followParent(conn, "scheduled_task_run", "scheduled_task", "schedule_id",
                "parent_schedule", recheck);
        changed += applyAttribution(conn, "scheduled_task_run",
                "SELECT id, space_id FROM scheduled_task_run WHERE schedule_id NOT IN"
                        + " (SELECT id FROM scheduled_task) AND (space_id IS NULL"
                        + (recheck ? " OR space_id <> " + QUARANTINE_SPACE_ID : "") + ")",
                QUARANTINE_SPACE_ID, "quarantine");
        return changed;
    }

    /** 子表按父表当前 space_id 跟随归属（按目标空间分组逐组应用并记清单） */
    private int followParent(Connection conn, String child, String parent, String fkColumn,
                             String basis, boolean recheck) throws Exception {
        java.util.Map<Integer, java.util.List<Integer>> idsByTarget = new java.util.HashMap<>();
        java.util.Map<Integer, java.util.List<Integer>> fromByTarget = new java.util.HashMap<>();
        try (java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(
                     "SELECT c.id, c.space_id, p.space_id FROM " + child + " c"
                             + " JOIN " + parent + " p ON p.id = c." + fkColumn
                             + " WHERE p.space_id IS NOT NULL AND (c.space_id IS NULL"
                             + (recheck ? " OR c.space_id <> p.space_id" : "") + ")")) {
            while (rs.next()) {
                int target = rs.getInt(3);
                idsByTarget.computeIfAbsent(target, k -> new java.util.ArrayList<>())
                        .add(rs.getInt(1));
                int from = rs.getInt(2);
                fromByTarget.computeIfAbsent(target, k -> new java.util.ArrayList<>())
                        .add(rs.wasNull() ? null : from);
            }
        }
        int changed = 0;
        for (java.util.Map.Entry<Integer, java.util.List<Integer>> e : idsByTarget.entrySet()) {
            changed += applyAttributionByIds(conn, child, e.getValue(),
                    fromByTarget.get(e.getKey()), e.getKey(), basis);
        }
        return changed;
    }

    /**
     * 把 selectSql（返回 id, space_id 两列）选中的行改归 toSpace，
     * 并逐行写入归属清单 space_attribution_log（from/to/basis）。
     */
    private int applyAttribution(Connection conn, String table, String selectSql,
                                 int toSpace, String basis) throws Exception {
        java.util.List<Integer> ids = new java.util.ArrayList<>();
        java.util.List<Integer> froms = new java.util.ArrayList<>();
        try (java.sql.Statement st = conn.createStatement();
             ResultSet rs = st.executeQuery(selectSql)) {
            while (rs.next()) {
                ids.add(rs.getInt(1));
                int from = rs.getInt(2);
                froms.add(rs.wasNull() ? null : from);
            }
        }
        return applyAttributionByIds(conn, table, ids, froms, toSpace, basis);
    }

    private int applyAttributionByIds(Connection conn, String table,
                                      java.util.List<Integer> ids,
                                      java.util.List<Integer> froms,
                                      int toSpace, String basis) throws Exception {
        if (ids.isEmpty()) {
            return 0;
        }
        try (java.sql.Statement st = conn.createStatement()) {
            st.executeUpdate("UPDATE " + table + " SET space_id = " + toSpace
                    + " WHERE id IN (" + joinIds(ids) + ")");
        }
        try (java.sql.PreparedStatement ps = conn.prepareStatement(
                "INSERT INTO space_attribution_log (table_name, row_id, from_space_id,"
                        + " to_space_id, basis) VALUES (?, ?, ?, ?, ?)")) {
            for (int i = 0; i < ids.size(); i++) {
                ps.setString(1, table);
                ps.setInt(2, ids.get(i));
                if (froms.get(i) == null) {
                    ps.setNull(3, java.sql.Types.INTEGER);
                } else {
                    ps.setInt(3, froms.get(i));
                }
                ps.setInt(4, toSpace);
                ps.setString(5, basis);
                ps.addBatch();
            }
            ps.executeBatch();
        }
        return ids.size();
    }

    private int countUnattributed(java.sql.Statement st) throws Exception {
        int total = 0;
        for (String table : SPACE_TABLES) {
            try (ResultSet rs = st.executeQuery(
                    "SELECT COUNT(*) FROM " + table + " WHERE space_id IS NULL")) {
                if (rs.next()) {
                    total += rs.getInt(1);
                }
            }
        }
        return total;
    }

    private int readSpaceMigrationVersion(java.sql.Statement st) {
        try (ResultSet rs = st.executeQuery(
                "SELECT config_value FROM sys_config WHERE config_key = '"
                        + SPACE_MIGRATION_VERSION_KEY + "'")) {
            if (rs.next() && rs.getString(1) != null) {
                return Integer.parseInt(rs.getString(1).trim());
            }
        } catch (Exception ignored) {
            // sys_config 不存在或值不可解析：按未迁移处理，走完整证据归属 + 复核
        }
        return 0;
    }

    /**
     * 迁移前备份（PR #67 第二轮 CR）：使用 SQLite VACUUM INTO 生成一致快照至同目录
     * .pre-space-v3.bak；只备一次，已有备份不覆盖（保留最早的迁移前状态）。
     * 备份失败抛异常中止迁移，避免无备份动存量归属。
     */
    private void backupDatabaseFileOnce() throws Exception {
        if (jdbcUrl == null || !jdbcUrl.startsWith("jdbc:sqlite:")) {
            throw new IllegalStateException("无法从 jdbcUrl 解析 SQLite 文件路径，空间迁移中止");
        }
        String path = jdbcUrl.substring("jdbc:sqlite:".length());
        if (":memory:".equals(path)) {
            log.warn("空间迁移：内存数据库无文件可备份，跳过备份");
            return;
        }
        java.io.File db = new java.io.File(path);
        java.io.File backup = new java.io.File(path + ".pre-space-v3.bak");
        if (!db.exists()) {
            return;
        }
        if (backup.exists()) {
            log.info("空间迁移：备份已存在，沿用 {}", backup.getAbsolutePath());
            return;
        }
        java.nio.file.Path tmp = java.nio.file.Files.createTempFile(
                backup.toPath().toAbsolutePath().getParent(), "space-backup-", ".tmp");
        try {
            // SQLite VACUUM INTO accepts an empty file and produces a consistent
            // database snapshot, including committed data in a WAL.
            try (Connection conn = dataSource.getConnection();
                 java.sql.Statement st = conn.createStatement()) {
                st.execute("VACUUM INTO '" + tmp.toString().replace("'", "''") + "'");
            }
            java.nio.file.Files.move(tmp, backup.toPath());
        } finally {
            java.nio.file.Files.deleteIfExists(tmp);
        }
        log.info("空间迁移：已备份迁移前数据库到 {}", backup.getAbsolutePath());
    }

    /** 归属清单表（PR #67 第二轮 CR）：每次迁移的逐行归属决定留痕，供审计与人工认领核对 */
    private void ensureAttributionLogTable() throws Exception {
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE TABLE IF NOT EXISTS space_attribution_log ("
                    + "id INTEGER PRIMARY KEY AUTOINCREMENT, table_name VARCHAR(50) NOT NULL,"
                    + "row_id INT NOT NULL, from_space_id INT, to_space_id INT NOT NULL,"
                    + "basis VARCHAR(30) NOT NULL,"
                    + "create_time DATETIME DEFAULT CURRENT_TIMESTAMP)");
        }
    }

    private static String joinIds(java.util.List<Integer> ids) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < ids.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append(ids.get(i));
        }
        return sb.toString();
    }

    /**
     * 存量迁移前只读盘点（Issue #64 / PR #67 Review）：仅 SELECT，不写任何数据。
     * 输出旧 task 按 creator_id 的分布与各业务表未归属行数，作为迁移口径与验收的证据留痕。
     */
    private void logSpaceInventory(java.sql.Statement st) throws Exception {
        StringBuilder sb = new StringBuilder("存量空间盘点（只读，迁移前）：");
        boolean any = false;
        try (ResultSet rs = st.executeQuery(
                "SELECT creator_id, COUNT(*) FROM task WHERE space_id IS NULL GROUP BY creator_id")) {
            while (rs.next()) {
                int count = rs.getInt(2);
                int creator = rs.getInt(1);
                sb.append("\n  task creator_id=").append(rs.wasNull() ? "NULL" : creator)
                        .append(" -> ").append(count).append(" 条");
                any = true;
            }
        }
        for (String table : SPACE_TABLES) {
            try (ResultSet rs = st.executeQuery(
                    "SELECT COUNT(*) FROM " + table + " WHERE space_id IS NULL")) {
                if (rs.next() && rs.getInt(1) > 0) {
                    sb.append("\n  ").append(table).append(" 未归属 ").append(rs.getInt(1)).append(" 行");
                    any = true;
                }
            }
        }
        if (any) {
            log.info(sb.toString());
        }
    }

    /**
     * 运营控制台存量迁移（Issue #30 扩版）：补 sys_user.must_change_pwd 列，
     * 补建 sys_config / ops_audit_log / job_run_log 三表，并保证开放注册开关有默认行（默认开启）。
     */
    private void ensureOpsTables() throws Exception {
        ensureColumn("sys_user", "must_change_pwd", "INT DEFAULT 0");
        ensureColumn("sys_user", "pwd_version", "INT DEFAULT 0"); // 会话失效版本（Issue #48）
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
                try (java.sql.PreparedStatement ins = conn.prepareStatement(
                        "INSERT INTO sys_user (username, password, real_name, role, account_type, status)"
                                + " VALUES ('opsadmin', ?, '平台运营', '平台管理员', 'OPS_ADMIN', '启用')")) {
                    // 补种也走哈希入库（Issue #47），演示口令仍为 123456
                    ins.setString(1, com.auv.dep.common.PasswordHasher.hash("123456"));
                    ins.executeUpdate();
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
        // 绩效归档身份盖戳列（Issue #51）：员工归档时把姓名/岗位盖进绩效记录，历史不随员工行消失
        ensureColumn("performance_record", "employee_name", "VARCHAR(50)");
        ensureColumn("performance_record", "employee_role", "VARCHAR(20)");
        // 员工软删除/归档标记（Issue #51 CR 修订：保留历史快照与审计证据，不再物理删除）
        ensureColumn("digital_employee", "archived", "INT DEFAULT 0");
        ensureColumn("digital_employee", "archived_time", "DATETIME");
        ensureColumn("task_comment", "request_key", "TEXT");
        // 发布幂等编号（Issue #429）：存量库补列+唯一索引，口径同留言 request_key
        ensureColumn("task", "request_key", "TEXT");
        try (Connection conn = dataSource.getConnection();
             java.sql.Statement st = conn.createStatement()) {
            st.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_task_comment_request "
                    + "ON task_comment(task_id, request_key)");
            st.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_task_request "
                    + "ON task(request_key)");
        }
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

    /**
     * 提交审核时间列（Issue #401）：新库由 schema.sql 建列；存量库补列时一次性回填。
     * 回填只认三条真实流转写下的系统步骤原文（手动提交的「<负责人> 提交审核」及种子
     * 「提交审核，…」形态、Vika 转入待审核、原生工单人工核对），普通备注含「提交审核」
     * 不得冒充；且只回填仍在待审核/已完成的工单，打回重做中的不恢复上一轮时间。
     * 列已存在时整步跳过，后续流转由状态变更直接落时，不再按文案推导。
     */
    private void ensureSubmitTimeColumn() throws Exception {
        try (Connection conn = dataSource.getConnection()) {
            boolean exists;
            try (ResultSet rs = conn.getMetaData().getColumns(null, null, "task", "submit_time")) {
                exists = rs.next();
            }
            if (exists) {
                return;
            }
            try (java.sql.Statement st = conn.createStatement()) {
                st.execute("ALTER TABLE task ADD COLUMN submit_time DATETIME");
                int filled = st.executeUpdate(
                        "UPDATE task SET submit_time = (SELECT MAX(s.step_time) FROM task_step s"
                                + " WHERE s.task_id = task.id AND s.space_id = task.space_id AND ("
                                + " s.content = 'Vika 执行完成，任务转入待审核，等待主管验收结算'"
                                + " OR s.content = '空间主人已人工核实选定回传与原生工单结束情况；待业务审核。'"
                                + " OR s.content = '提交审核' OR s.content LIKE '提交审核，%'"
                                + " OR s.content LIKE '% 提交审核'))"
                                + " WHERE status IN ('待审核', '已完成')");
                log.info("存量库迁移：已为 task 补列 submit_time 并回填 {} 行", filled);
            }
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
