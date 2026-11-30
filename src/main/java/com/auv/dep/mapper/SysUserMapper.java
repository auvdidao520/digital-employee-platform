package com.auv.dep.mapper;

import com.auv.dep.entity.SysUser;
import org.apache.ibatis.annotations.Param;

public interface SysUserMapper {
    SysUser findByUsername(@Param("username") String username);
}
