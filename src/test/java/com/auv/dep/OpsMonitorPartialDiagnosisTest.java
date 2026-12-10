package com.auv.dep;

import com.auv.dep.entity.JobRunLog;
import com.auv.dep.mapper.JobRunLogMapper;
import com.auv.dep.service.impl.OpsServiceImpl;
import com.auv.dep.service.vika.VikaProperties;
import org.junit.Test;

import javax.sql.DataSource;
import java.io.PrintWriter;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
import java.sql.Statement;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.logging.Logger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * Issue #345：运行监控分区诊断——执行记录读取失败只标记不可用，
 * 不得吞掉已确认的应用/数据库状态，也不得把异常写成「无记录」或「连通」。
 */
public class OpsMonitorPartialDiagnosisTest {

    private OpsServiceImpl service(DataSource ds, JobRunLogMapper mapper) throws Exception {
        OpsServiceImpl impl = new OpsServiceImpl();
        set(impl, "dataSource", ds);
        set(impl, "jobRunLogMapper", mapper);
        set(impl, "vikaProperties", new VikaProperties());
        return impl;
    }

    private void set(Object target, String field, Object value) throws Exception {
        Field f = target.getClass().getDeclaredField(field);
        f.setAccessible(true);
        f.set(target, value);
    }

    private DataSource dataSource(boolean up) {
        return new DataSource() {
            public Connection getConnection() throws SQLException {
                if (!up) throw new SQLException("db down");
                Statement st = (Statement) Proxy.newProxyInstance(getClass().getClassLoader(),
                        new Class<?>[]{Statement.class}, (p, m, a) -> {
                            if ("executeQuery".equals(m.getName())) {
                                return Proxy.newProxyInstance(getClass().getClassLoader(),
                                        new Class<?>[]{ResultSet.class}, (p2, m2, a2) -> null);
                            }
                            return null;
                        });
                return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(),
                        new Class<?>[]{Connection.class}, (p, m, a) ->
                        "createStatement".equals(m.getName()) ? st : null);
            }
            public Connection getConnection(String u, String p) throws SQLException { return getConnection(); }
            public PrintWriter getLogWriter() { return null; }
            public void setLogWriter(PrintWriter out) { }
            public void setLoginTimeout(int seconds) { }
            public int getLoginTimeout() { return 0; }
            public Logger getParentLogger() throws SQLFeatureNotSupportedException {
                throw new SQLFeatureNotSupportedException();
            }
            public <T> T unwrap(Class<T> iface) throws SQLException { throw new SQLException(); }
            public boolean isWrapperFor(Class<?> iface) { return false; }
        };
    }

    private JobRunLogMapper mapper(boolean fail) {
        return (JobRunLogMapper) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{JobRunLogMapper.class}, (p, m, a) -> {
                    if ("findRecent".equals(m.getName())) {
                        if (fail) throw new RuntimeException("log query failed");
                        JobRunLog log = new JobRunLog();
                        log.setJobName("每日同步");
                        log.setResult("成功");
                        return Collections.singletonList(log);
                    }
                    return 0;
                });
    }

    @Test
    public void dbDownKeepsDiagnosisAndMarksRunsUnavailable() throws Exception {
        Map<String, Object> m = service(dataSource(false), mapper(true)).monitor();
        assertEquals("运行中", m.get("serverStatus"));
        assertTrue("数据库异常应如实返回，实际：" + m.get("dbStatus"),
                String.valueOf(m.get("dbStatus")).startsWith("异常"));
        assertEquals(Boolean.FALSE, m.get("jobRunsAvailable"));
        assertTrue(m.get("jobRuns") instanceof List);
        assertTrue(((List<?>) m.get("jobRuns")).isEmpty());
    }

    @Test
    public void logFailureAloneDoesNotHideHealthyDb() throws Exception {
        Map<String, Object> m = service(dataSource(true), mapper(true)).monitor();
        assertEquals("连通", m.get("dbStatus"));
        assertEquals(Boolean.FALSE, m.get("jobRunsAvailable"));
    }

    @Test
    public void healthyDbStillShowsActualHistory() throws Exception {
        Map<String, Object> m = service(dataSource(true), mapper(false)).monitor();
        assertEquals("连通", m.get("dbStatus"));
        assertEquals(Boolean.TRUE, m.get("jobRunsAvailable"));
        List<?> runs = (List<?>) m.get("jobRuns");
        assertEquals(1, runs.size());
        assertEquals("每日同步", ((Map<?, ?>) runs.get(0)).get("jobName"));
    }
}
