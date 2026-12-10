package com.auv.dep.service.impl;

import com.auv.dep.entity.KnowledgeEntry;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.KnowledgeEntryMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.entity.Task;
import com.auv.dep.service.KnowledgeService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
public class KnowledgeServiceImpl implements KnowledgeService {

    @Autowired
    private KnowledgeEntryMapper knowledgeMapper;
    @Autowired
    private TaskMapper taskMapper;
    @Autowired
    private TaskStepMapper taskStepMapper;

    @Override
    public List<KnowledgeEntry> list(Integer spaceId, String category, String keyword) {
        String literalKeyword = keyword == null ? null : keyword
                .replace("!", "!!").replace("%", "!%").replace("_", "!_");
        return knowledgeMapper.findList(spaceId, category, literalKeyword);
    }

    @Override
    public KnowledgeEntry get(Integer spaceId, Integer id) {
        KnowledgeEntry entry = knowledgeMapper.findById(id);
        return entry == null || !spaceId.equals(entry.getSpaceId()) ? null : entry;
    }

    @Override
    public List<String> categories(Integer spaceId) {
        return knowledgeMapper.findCategories(spaceId);
    }

    @Override
    @Transactional
    public KnowledgeEntry createManual(Integer spaceId, KnowledgeEntry entry) {
        entry.setSpaceId(spaceId); // 归属由服务端会话决定（Issue #64）
        if (entry.getTitle() == null || entry.getTitle().trim().isEmpty()) {
            throw new IllegalArgumentException("标题不能为空");
        }
        if (entry.getCategory() == null || entry.getCategory().trim().isEmpty()) {
            entry.setCategory("复盘经验");
        }
        entry.setSourceType("手动");
        entry.setSourceEmployeeId(null);
        entry.setSourceTaskId(null);
        knowledgeMapper.insert(entry);
        return knowledgeMapper.findById(entry.getId());
    }

    @Override
    @Transactional
    public KnowledgeEntry depositFromTask(Integer spaceId, Integer taskId, String title, String category) {
        Task task = taskMapper.findById(taskId);
        if (task == null || !spaceId.equals(task.getSpaceId())) {
            throw new IllegalArgumentException("任务不存在：" + taskId);
        }
        if (!"已完成".equals(task.getStatus())) {
            throw new IllegalArgumentException("仅已完成任务可沉淀到知识库（当前状态：" + task.getStatus() + "）");
        }
        StringBuilder content = new StringBuilder();
        if (task.getDeliverable() != null && !task.getDeliverable().isEmpty()) {
            content.append("产出：").append(task.getDeliverable()).append("\n");
        }
        if (task.getContent() != null && !task.getContent().isEmpty()) {
            content.append("任务背景：").append(task.getContent()).append("\n");
        }
        List<TaskStep> steps = taskStepMapper.findByTaskId(taskId);
        if (steps != null && !steps.isEmpty()) {
            content.append("执行轨迹：");
            for (int i = 0; i < steps.size(); i++) {
                if (i > 0) {
                    content.append(" → ");
                }
                content.append(steps.get(i).getContent());
            }
        }
        KnowledgeEntry entry = new KnowledgeEntry();
        entry.setSpaceId(spaceId);
        entry.setTitle(title != null && !title.trim().isEmpty() ? title.trim() : task.getTitle());
        entry.setCategory(category != null && !category.trim().isEmpty() ? category.trim() : "复盘经验");
        entry.setContent(content.toString().trim());
        entry.setSourceType("任务沉淀");
        entry.setSourceEmployeeId(task.getAssigneeId());
        entry.setSourceTaskId(taskId);
        // 同一次沉淀的连点/重试幂等（#269）：已有完全相同条目则直接返回，不再追加；
        // 不同标题/分类/内容仍新建，历史条目不删。
        KnowledgeEntry existing = knowledgeMapper.findIdenticalDeposit(
                entry.getSpaceId(), entry.getSourceTaskId(), entry.getTitle(),
                entry.getCategory(), entry.getContent());
        if (existing != null) {
            return existing;
        }
        knowledgeMapper.insert(entry);
        return knowledgeMapper.findById(entry.getId());
    }
}
