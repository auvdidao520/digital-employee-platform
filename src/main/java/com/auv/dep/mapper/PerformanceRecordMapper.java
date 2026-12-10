package com.auv.dep.mapper;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.vo.RankingVO;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface PerformanceRecordMapper {
    int insert(PerformanceRecord record);
    PerformanceRecord findByTaskId(Integer taskId);
    /** 某空间内每位员工最新一条记录，按综合分倒序（排行榜，Issue #64 按空间过滤） */
    List<RankingVO> findRanking(@Param("spaceId") Integer spaceId);
    List<PerformanceRecord> findByEmployeeId(Integer employeeId);
    PerformanceRecord findLatestByEmployeeId(Integer employeeId);
}
