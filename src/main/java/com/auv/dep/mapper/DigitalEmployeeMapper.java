package com.auv.dep.mapper;

import com.auv.dep.entity.DigitalEmployee;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface DigitalEmployeeMapper {
    List<DigitalEmployee> findAll();
    DigitalEmployee findById(Integer id);
    int insert(DigitalEmployee employee);
    int update(DigitalEmployee employee);
    int deleteById(Integer id);
    int countAll();
    /** 全体员工 avg_score 的平均值（看板用），无数据返回 null */
    Double avgOfAvgScore();
    /** 员工当前进行中任务数（待接单/执行中/待审核），Router 负载依据 */
    int countActiveTasks(Integer employeeId);
    /** 同上，但排除指定任务自身（智能体容量校验用，Issue #24） */
    int countActiveTasksExcluding(@Param("employeeId") Integer employeeId,
                                  @Param("excludeTaskId") Integer excludeTaskId);
    /** 结算后刷新员工累计完成数与平均绩效分 */
    int refreshStats(Integer employeeId);
}
