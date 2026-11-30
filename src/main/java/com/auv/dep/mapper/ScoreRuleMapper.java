package com.auv.dep.mapper;

import com.auv.dep.entity.ScoreRule;
import org.apache.ibatis.annotations.Param;

public interface ScoreRuleMapper {
    /** 某空间的评分规则（Issue #64：规则按空间各一份，不再是全平台单行） */
    ScoreRule findBySpace(@Param("spaceId") Integer spaceId);
    int insert(ScoreRule rule);
    int update(ScoreRule rule);
}
