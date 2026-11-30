package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.service.EmployeeService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
public class EmployeeController {

    @Autowired
    private EmployeeService employeeService;

    /** 旧档案页已被智能体管理取代（Issue #24），保留旧路径重定向避免书签失效 */
    @GetMapping("/employee/list")
    public String page() {
        return "redirect:/agent/list";
    }

    @GetMapping("/api/employees")
    @ResponseBody
    public ApiResult list() {
        return ApiResult.ok(employeeService.list());
    }

    @GetMapping("/api/employees/{id}")
    @ResponseBody
    public ApiResult get(@PathVariable Integer id) {
        DigitalEmployee employee = employeeService.get(id);
        return employee == null ? ApiResult.fail("员工不存在：" + id) : ApiResult.ok(employee);
    }

    @PostMapping("/api/employees")
    @ResponseBody
    public ApiResult create(@RequestBody DigitalEmployee employee) {
        return ApiResult.ok(employeeService.create(employee));
    }

    @PutMapping("/api/employees/{id}")
    @ResponseBody
    public ApiResult update(@PathVariable Integer id, @RequestBody DigitalEmployee employee) {
        employee.setId(id);
        try {
            return employeeService.update(employee) ? ApiResult.ok() : ApiResult.fail("更新失败");
        } catch (IllegalStateException e) {
            // 已归档员工档案冻结（Issue #51 CR 修订）：原因直接回给前端展示
            return ApiResult.fail(e.getMessage());
        }
    }

    /** DELETE 语义为归档（软删除，Issue #51 CR 修订）：员工行与历史证据保留，仅退出在册与派单 */
    @DeleteMapping("/api/employees/{id}")
    @ResponseBody
    public ApiResult delete(@PathVariable Integer id) {
        try {
            return employeeService.delete(id) ? ApiResult.ok() : ApiResult.fail("员工不存在或已归档：" + id);
        } catch (IllegalStateException e) {
            // 归档守卫（Issue #51）：有进行中任务/启用中定时指派等原因直接回给前端展示
            return ApiResult.fail(e.getMessage());
        }
    }
}
