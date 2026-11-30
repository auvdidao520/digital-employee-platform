package com.auv.dep.mapper;

import org.apache.ibatis.annotations.Param;

public interface SysConfigMapper {
    String getValue(@Param("key") String key);

    /** 插入或更新（SQLite UPSERT） */
    int setValue(@Param("key") String key, @Param("value") String value);
}
