package com.auv.dep.mapper;

import com.auv.dep.entity.ScoreRule;

public interface ScoreRuleMapper {
    ScoreRule findCurrent();
    int update(ScoreRule rule);
}
