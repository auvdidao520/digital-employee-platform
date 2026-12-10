package com.auv.dep.service.impl;

import com.auv.dep.common.TaskStateException;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.entity.TaskStep;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.mapper.TaskStepMapper;
import com.auv.dep.service.AgentService;
import com.auv.dep.service.RouterService;
import com.auv.dep.vo.DispatchResultVO;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;

/**
 * Router 派单策略（可解释打分）：
 *   技能匹配 50 分：任务 requiredSkill 命中员工 skills 清单得满分，未命中 0 分；
 *   负载     30 分：进行中任务（待接单/执行中/待审核）每多一个扣 6 分，扣完为止；
 *   历史绩效 20 分：员工平均绩效分 × 0.2。
 * 三项合计最高者得单；派单理由写入 task_step 留痕，任务状态置为「待接单」。
 */
@Service
public class RouterServiceImpl implements RouterService {

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private TaskMapper taskMapper;

    @Autowired
    private TaskStepMapper taskStepMapper;

    @Autowired
    private AgentService agentService;

    @Override
    @Transactional
    public DispatchResultVO dispatch(Task task) {
        List<DigitalEmployee> candidates = new ArrayList<>();
        // 候选只限任务所属空间的员工（Issue #64）：Router 不跨空间派单
        for (DigitalEmployee e : employeeMapper.findAllInSpace(task.getSpaceId())) {
            // 智能体容量约束（Issue #24）：已停用、并发已满或今日已达上限的智能体不进候选
            if (agentService.isAvailable(e, task.getId())) {
                candidates.add(e);
            }
        }
        if (candidates.isEmpty()) {
            throw new TaskStateException("没有可派单的数字员工（全部停用或已达并发/每日上限）");
        }

        String requiredSkill = task.getRequiredSkill() == null ? "" : task.getRequiredSkill().trim();
        DigitalEmployee best = null;
        double bestScore = -1;
        boolean bestSkillHit = false;
        int bestLoad = 0;
        for (DigitalEmployee e : candidates) {
            boolean skillHit = hasSkill(e.getSkills(), requiredSkill);
            int load = employeeMapper.countActiveTasks(e.getId());
            double score = (skillHit ? 50 : 0)
                    + Math.max(0, 30 - load * 6)
                    + (e.getAvgScore() == null ? 0 : e.getAvgScore() * 0.2);
            if (score > bestScore) {
                bestScore = score;
                best = e;
                bestSkillHit = skillHit;
                bestLoad = load;
            }
        }

        // 组装派单理由（与前端原型文案风格一致），写入执行步骤留痕
        List<String> parts = new ArrayList<>();
        if (!requiredSkill.isEmpty()) {
            parts.add(bestSkillHit
                    ? "技能匹配「" + requiredSkill + "」"
                    : "无完全匹配技能，按负载与绩效择优");
        }
        parts.add(bestLoad == 0 ? "当前无进行中任务（负载最低）" : "当前进行中任务 " + bestLoad + " 个");
        parts.add("历史绩效 " + (best.getAvgScore() == null ? 0 : best.getAvgScore()) + " 分");
        String reason = "Router 派单：" + String.join(" + ", parts) + "，派给" + best.getName();

        if (taskMapper.claimPendingAssignment(task.getSpaceId(), task.getId(), best.getId()) != 1) {
            throw new TaskStateException("该工单不再处于「待派发」状态，未重复派单");
        }

        TaskStep step = new TaskStep();
        step.setSpaceId(task.getSpaceId());
        step.setTaskId(task.getId());
        step.setContent(reason);
        taskStepMapper.insert(step);

        // 按得单智能体的当前配置生成执行上下文快照并留痕（Issue #24），后续执行以快照为准
        agentService.saveContext(agentService.prepareContext(task, best, "Router 自动派单"));

        DispatchResultVO result = new DispatchResultVO();
        result.setEmployeeId(best.getId());
        result.setEmployeeName(best.getName());
        result.setReason(reason);
        result.setRouterScore(Math.round(bestScore * 10) / 10.0);
        return result;
    }

    private boolean hasSkill(String skills, String required) {
        if (skills == null || required.isEmpty()) {
            return false;
        }
        for (String skill : skills.split("[,，]")) {
            if (required.equals(skill.trim())) return true;
        }
        return false;
    }
}
