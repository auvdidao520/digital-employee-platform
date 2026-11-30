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
            return;
        }
        ResourceDatabasePopulator populator = new ResourceDatabasePopulator();
        populator.setSqlScriptEncoding("UTF-8");
        populator.addScript(new ClassPathResource("sql/schema.sql"));
        populator.addScript(new ClassPathResource("sql/seed.sql"));
        populator.execute(dataSource);
        log.info("SQLite 首次启动初始化完成：已建表并导入种子数据");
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
