package com.auv.dep.service;

import java.util.Map;

public interface DashboardService {
    /** 总览看板汇总数据，字段与契约 v1 /api/dashboard/summary 对齐 */
    Map<String, Object> summary();
}
