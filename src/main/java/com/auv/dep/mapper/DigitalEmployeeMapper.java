package com.auv.dep.mapper;

import com.auv.dep.entity.DigitalEmployee;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface DigitalEmployeeMapper {
    /** 某空间的全部员工（Issue #64：员工列表必须带空间范围） */
    List<DigitalEmployee> findAllInSpace(@Param("spaceId") Integer spaceId);
    DigitalEmployee findById(Integer id);
    int insert(DigitalEmployee employee);
    int update(DigitalEmployee employee);
    /** 归档（软删除，Issue #51 CR 修订）：只置 archived 标记与时间，不物理删行；不再提供物理删除入口。
        更新限定当前空间（Issue #64 复核清单 1），防跨空间按 id 归档他人员工 */
    int archiveById(@Param("id") Integer id, @Param("spaceId") Integer spaceId);
    /** 平台口径总量（运营总览用，跨空间，Issue #30） */
    int countAll();
    /** 某空间的员工数（看板与运营空间聚合用，Issue #64） */
    int countInSpace(@Param("spaceId") Integer spaceId);
    /** 某空间员工 avg_score 的平均值（看板用，Issue #64） */
    Double avgOfAvgScoreInSpace(@Param("spaceId") Integer spaceId);
    /** 员工当前进行中任务数（待接单/执行中/待审核），Router 负载依据 */
    int countActiveTasks(Integer employeeId);
    /** 同上，但排除指定任务自身（智能体容量校验用，Issue #24） */
    int countActiveTasksExcluding(@Param("employeeId") Integer employeeId,
                                  @Param("excludeTaskId") Integer excludeTaskId);
    /** 结算后刷新员工累计完成数与平均绩效分 */
    int refreshStats(Integer employeeId);
}
