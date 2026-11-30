package com.auv.dep.service;

import com.auv.dep.entity.Task;
import com.auv.dep.vo.DispatchResultVO;

public interface RouterService {
    /**
     * Router 自动派单：候选为状态正常的员工，综合三项排序——
     * 技能匹配（任务 requiredSkill 与员工 skills 的包含关系）、
     * 当前负载（进行中任务数，越少越好）、历史平均绩效分。
     * 选中后写入 task_step 派单记录（含理由），任务状态置为「待接单」。
     */
    DispatchResultVO dispatch(Task task);
}
