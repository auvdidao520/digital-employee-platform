package com.auv.dep.service.impl;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.service.EmployeeService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
public class EmployeeServiceImpl implements EmployeeService {

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Override
    public List<DigitalEmployee> list() {
        return employeeMapper.findAll();
    }

    @Override
    public DigitalEmployee get(Integer id) {
        return employeeMapper.findById(id);
    }

    @Override
    @Transactional
    public DigitalEmployee create(DigitalEmployee employee) {
        if (employee.getStatus() == null) {
            employee.setStatus("空闲");
        }
        employeeMapper.insert(employee);
        return employee;
    }

    @Override
    @Transactional
    public boolean update(DigitalEmployee employee) {
        return employeeMapper.update(employee) > 0;
    }

    @Override
    @Transactional
    public boolean delete(Integer id) {
        return employeeMapper.deleteById(id) > 0;
    }
}
