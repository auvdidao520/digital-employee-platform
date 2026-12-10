package com.auv.dep.mapper;

import com.auv.dep.entity.KnowledgeEntry;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface KnowledgeEntryMapper {
    List<KnowledgeEntry> findList(@Param("spaceId") Integer spaceId,
                                  @Param("category") String category,
                                  @Param("keyword") String keyword);
    KnowledgeEntry findById(Integer id);
    int insert(KnowledgeEntry entry);
    List<String> findCategories(@Param("spaceId") Integer spaceId);
}
