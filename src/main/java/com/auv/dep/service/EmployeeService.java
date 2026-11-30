package com.auv.dep.service;

import com.auv.dep.entity.DigitalEmployee;

import java.util.List;

public interface EmployeeService {
    /** 空间隔离（Issue #64）：全部方法带 spaceId（当前登录空间主人 id），跨空间按不存在处理 */
    List<DigitalEmployee> list(Integer spaceId);
    DigitalEmployee get(Integer spaceId, Integer id);
    DigitalEmployee create(Integer spaceId, DigitalEmployee employee);
    boolean update(Integer spaceId, DigitalEmployee employee);
    boolean delete(Integer spaceId, Integer id);
}
