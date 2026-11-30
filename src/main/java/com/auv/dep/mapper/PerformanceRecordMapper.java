package com.auv.dep.mapper;

import com.auv.dep.entity.PerformanceRecord;
import com.auv.dep.vo.RankingVO;

import java.util.List;

public interface PerformanceRecordMapper {
    int insert(PerformanceRecord record);
    PerformanceRecord findByTaskId(Integer taskId);
    /** 每位员工最新一条记录，按综合分倒序（排行榜） */
    List<RankingVO> findRanking();
    List<PerformanceRecord> findByEmployeeId(Integer employeeId);
    PerformanceRecord findLatestByEmployeeId(Integer employeeId);
}
