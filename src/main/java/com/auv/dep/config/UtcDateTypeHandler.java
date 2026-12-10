package com.auv.dep.config;

import org.apache.ibatis.type.BaseTypeHandler;
import org.apache.ibatis.type.JdbcType;

import java.sql.CallableStatement;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.Date;

/**
 * SQLite 时间列的统一读写口径（Issue #274）：
 *
 * <ul>
 *   <li>文本值一律是 UTC 墙钟（{@code CURRENT_TIMESTAMP} 的存储形态，
 *       {@code yyyy-MM-dd HH:mm:ss}，可带小数秒），读取时按 UTC 解析为时刻；</li>
 *   <li>整数值是 epoch 毫秒（驱动 {@code setTimestamp} 的既有存储形态），直接还原时刻；</li>
 *   <li>写入沿用 {@code setTimestamp} 存 epoch 毫秒，与历史显式写入值完全兼容。</li>
 * </ul>
 *
 * 驱动默认的 {@code getTimestamp} 会把 UTC 文本按 JVM 默认时区解析，JVM 设为
 * Asia/Shanghai 时新建工单的创建时间因此少 8 小时。本处理器绕开驱动的时区解析，
 * 使同一存储值在任何 JVM 默认时区下读出的时刻一致；展示层再由
 * {@code @JsonFormat(timezone = "GMT+8")} 转成北京时间。
 */
public class UtcDateTypeHandler extends BaseTypeHandler<Date> {

    private static final DateTimeFormatter[] TEXT_FORMATS = {
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"),
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"),
    };

    @Override
    public void setNonNullParameter(PreparedStatement ps, int i, Date parameter, JdbcType jdbcType)
            throws SQLException {
        ps.setTimestamp(i, new Timestamp(parameter.getTime()));
    }

    @Override
    public Date getNullableResult(ResultSet rs, String columnName) throws SQLException {
        return toDate(rs.getString(columnName));
    }

    @Override
    public Date getNullableResult(ResultSet rs, int columnIndex) throws SQLException {
        return toDate(rs.getString(columnIndex));
    }

    @Override
    public Date getNullableResult(CallableStatement cs, int columnIndex) throws SQLException {
        return toDate(cs.getString(columnIndex));
    }

    // 必须用 getString 取原始存储值：驱动 getObject 会按列声明类型把文本
    // 预先解析成 Timestamp（JVM 默认时区），正是本 Issue 的错误来源。
    private Date toDate(String value) throws SQLException {
        if (value == null) {
            return null;
        }
        String text = value.trim();
        if (text.isEmpty()) {
            return null;
        }
        if (text.matches("-?\\d+")) {
            return new Date(Long.parseLong(text));
        }
        String normalized = text.replace('T', ' ');
        for (DateTimeFormatter format : TEXT_FORMATS) {
            try {
                LocalDateTime parsed = LocalDateTime.parse(normalized, format);
                return Date.from(parsed.toInstant(ZoneOffset.UTC));
            } catch (DateTimeParseException ignored) {
                // 尝试下一种已知文本形态
            }
        }
        try {
            LocalDate day = LocalDate.parse(normalized, DateTimeFormatter.ISO_LOCAL_DATE);
            return Date.from(day.atStartOfDay(ZoneOffset.UTC).toInstant());
        } catch (DateTimeParseException e) {
            throw new SQLException("无法按 UTC 解析 SQLite 时间文本: " + text, e);
        }
    }
}
