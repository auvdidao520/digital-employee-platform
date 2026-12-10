package com.auv.dep.mapper;

import com.auv.dep.entity.KnowledgeEntry;
import org.apache.ibatis.annotations.Param;

import java.util.List;

public interface KnowledgeEntryMapper {
    List<KnowledgeEntry> findList(@Param("spaceId") Integer spaceId,
                                  @Param("category") String category,
                                  @Param("keyword") String keyword);
    KnowledgeEntry findById(Integer id);
    KnowledgeEntry findIdenticalDeposit(@Param("spaceId") Integer spaceId,
                                        @Param("sourceTaskId") Integer sourceTaskId,
                                        @Param("title") String title,
                                        @Param("category") String category,
                                        @Param("content") String content);
    int insert(KnowledgeEntry entry);
    List<String> findCategories(@Param("spaceId") Integer spaceId);
}
