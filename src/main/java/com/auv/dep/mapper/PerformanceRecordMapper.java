package com.auv.dep.mapper;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.vo.RankingVO;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface PerformanceRecordMapper {
    int insert(PerformanceRecord record);

    /** 删除员工前把身份盖戳进其绩效记录（Issue #51 归档）：之后记录脱离员工行仍可读出姓名/岗位 */
    int archiveEmployeeIdentity(@org.apache.ibatis.annotations.Param("employeeId") Integer employeeId,
                                @org.apache.ibatis.annotations.Param("employeeName") String employeeName,
                                @org.apache.ibatis.annotations.Param("employeeRole") String employeeRole);
    PerformanceRecord findByTaskId(Integer taskId);
    /** 某空间内每位员工最新一条记录，按综合分倒序（排行榜，Issue #64 按空间过滤） */
    List<RankingVO> findRanking(@Param("spaceId") Integer spaceId);
    List<PerformanceRecord> findByEmployeeId(Integer employeeId);
    PerformanceRecord findLatestByEmployeeId(Integer employeeId);
}
