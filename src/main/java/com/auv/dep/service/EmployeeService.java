package com.auv.dep.service;

import com.auv.dep.entity.DigitalEmployee;

import java.util.List;

public interface EmployeeService {
    List<DigitalEmployee> list();
    DigitalEmployee get(Integer id);
    DigitalEmployee create(DigitalEmployee employee);
    boolean update(DigitalEmployee employee);
    boolean delete(Integer id);
}
