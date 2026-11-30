package com.auv.dep.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.File;

/**
 * 在数据源初始化之前创建 SQLite 数据文件所在目录（Issue #12）。
 *
 * SQLite 驱动不会自动创建父目录，而 Druid 在 init 时即建立物理连接，
 * 目录不存在会直接启动失败。故用一个无依赖的小 Bean 抢先建目录，
 * spring.xml 中让 dataSource depends-on 本 Bean 保证顺序。
 */
public class DataDirectoryCreator {

    private static final Logger log = LoggerFactory.getLogger(DataDirectoryCreator.class);

    private String jdbcUrl;

    public void setJdbcUrl(String jdbcUrl) {
        this.jdbcUrl = jdbcUrl;
    }

    /** init-method：jdbc:sqlite:./data/dep.db -> 创建 ./data 目录 */
    public void create() {
        if (jdbcUrl == null) {
            return;
        }
        String path = jdbcUrl.replaceFirst("^jdbc:sqlite:", "");
        int q = path.indexOf('?');
        if (q >= 0) {
            path = path.substring(0, q);
        }
        if (":memory:".equals(path) || path.isEmpty()) {
            return;
        }
        File parent = new File(path).getAbsoluteFile().getParentFile();
        if (parent != null && !parent.exists() && parent.mkdirs()) {
            log.info("已创建 SQLite 数据目录：{}", parent);
        }
    }
}
