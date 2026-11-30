package com.auv.dep.mapper;

import com.auv.dep.entity.OpsAuditLog;

import java.util.List;

public interface OpsAuditLogMapper {
    int insert(OpsAuditLog log);

    /** 最近 N 条审计记录（运营后台审计日志页，只读） */
    List<OpsAuditLog> findRecent(int limit);
}
