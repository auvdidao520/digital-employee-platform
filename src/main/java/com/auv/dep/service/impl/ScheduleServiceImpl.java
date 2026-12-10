package com.auv.dep.service.impl;

import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.ScheduledTask;
import com.auv.dep.entity.ScheduledTaskRun;
import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.ScheduledTaskMapper;
import com.auv.dep.service.ScheduleService;
import com.auv.dep.service.TaskService;
import com.auv.dep.vo.DispatchResultVO;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class ScheduleServiceImpl implements ScheduleService {

    private static final Logger log = LoggerFactory.getLogger(ScheduleServiceImpl.class);

    /** 预设频率 → cron（Spring 6 字段：秒 分 时 日 月 周） */
    public static final Map<String, String> PRESETS = new LinkedHashMap<>();
    static {
        PRESETS.put("HOURLY", "0 0 * * * *");
        PRESETS.put("DAILY", "0 0 9 * * *");
        PRESETS.put("WEEKLY", "0 0 9 * * MON");
    }

    @Autowired
    private ScheduledTaskMapper scheduleMapper;
    @Autowired
    private TaskService taskService;
    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    /**
     * 指派员工校验（Issue #51 CR 修订）：定时任务不得指向不存在或已归档（软删除）的员工。
     * 创建/更新/重新启用时统一校验；归档守卫已拦「启用中指派」，"先停用→归档员工→再启用"
     * 的路径由这里的 toggle 校验兜底。
     */
    private void validateAssignee(ScheduledTask s) {
        if (s.getAssigneeId() == null) {
            return;
        }
        DigitalEmployee e = employeeMapper.findById(s.getAssigneeId());
        if (e == null) {
            throw new IllegalArgumentException("指派员工不存在：" + s.getAssigneeId());
        }
        if (e.archivedFlag()) {
            throw new IllegalArgumentException("指派员工「" + e.getName() + "」已归档，请改派或清空指派（走 Router 派单）");
        }
    }

    /** 指派人必须同属该空间（Issue #64）：跨空间员工按不存在拒绝，避免到期触发时才失败 */
    private void requireAssigneeInSpace(Integer spaceId, ScheduledTask s) {
        if (s.getAssigneeId() == null) {
            return;
        }
        com.auv.dep.entity.DigitalEmployee e = employeeMapper.findById(s.getAssigneeId());
        if (e == null || !spaceId.equals(e.getSpaceId())) {
            throw new IllegalArgumentException("智能体不存在：" + s.getAssigneeId());
        }
    }

    @Override
    public List<ScheduledTask> list(Integer spaceId) {
        return scheduleMapper.findAll(spaceId);
    }

    @Override
    public ScheduledTask get(Integer spaceId, Integer id) {
        ScheduledTask s = scheduleMapper.findById(id);
        return s == null || !spaceId.equals(s.getSpaceId()) ? null : s;
    }

    /** 归属校验：定时任务不存在或不属于该空间统一返回 null（Issue #64） */
    private ScheduledTask requireInSpace(Integer spaceId, Integer id) {
        ScheduledTask s = scheduleMapper.findById(id);
        return s == null || !spaceId.equals(s.getSpaceId()) ? null : s;
    }

    /** 校验并归一：预设频率覆盖 cron；cron 必须可解析；重算下次执行时间 */
    private void normalize(ScheduledTask s) {
        String preset = s.getPreset() == null ? "CUSTOM" : s.getPreset();
        if (PRESETS.containsKey(preset)) {
            s.setCronExpr(PRESETS.get(preset));
        }
        s.setPreset(preset);
        if (s.getCronExpr() == null || !CronExpression.isValidExpression(s.getCronExpr())) {
            throw new IllegalArgumentException("cron 表达式不合法：" + s.getCronExpr());
        }
        if (s.getEnabled() == null) {
            s.setEnabled(1);
        }
        s.setNextRunAt(nextFrom(s.getCronExpr(), LocalDateTime.now()));
    }

    private Date nextFrom(String cron, LocalDateTime base) {
        LocalDateTime next = CronExpression.parse(cron).next(base);
        return next == null ? null : Date.from(next.atZone(ZoneId.systemDefault()).toInstant());
    }

    @Override
    @Transactional
    public ScheduledTask create(Integer spaceId, ScheduledTask schedule) {
        schedule.setSpaceId(spaceId); // 归属由服务端会话决定（Issue #64）
        requireAssigneeInSpace(spaceId, schedule);
        normalize(schedule);
        validateAssignee(schedule);
        scheduleMapper.insert(schedule);
        return scheduleMapper.findById(schedule.getId());
    }

    @Override
    @Transactional
    public ScheduledTask update(Integer spaceId, ScheduledTask schedule) {
        ScheduledTask previous = requireInSpace(spaceId, schedule.getId());
        if (previous == null) {
            return null;
        }
        if (schedule.getEnabled() == null) {
            schedule.setEnabled(previous.getEnabled());
        }
        schedule.setSpaceId(spaceId);
        requireAssigneeInSpace(spaceId, schedule);
        normalize(schedule);
        validateAssignee(schedule);
        scheduleMapper.update(schedule);
        return scheduleMapper.findById(schedule.getId());
    }

    @Override
    @Transactional
    public boolean delete(Integer spaceId, Integer id) {
        if (requireInSpace(spaceId, id) == null) {
            return false;
        }
        return scheduleMapper.deleteById(id) > 0;
    }

    @Override
    @Transactional
    public ScheduledTask toggle(Integer spaceId, Integer id, boolean enabled) {
        ScheduledTask s = requireInSpace(spaceId, id);
        if (s == null) {
            return null;
        }
        if (enabled) {
            validateAssignee(s);
        }
        s.setEnabled(enabled ? 1 : 0);
        if (enabled) {
            s.setNextRunAt(nextFrom(s.getCronExpr(), LocalDateTime.now()));
        }
        scheduleMapper.update(s);
        return scheduleMapper.findById(id);
    }

    @Override
    public List<ScheduledTaskRun> runs(Integer spaceId, Integer scheduleId) {
        if (requireInSpace(spaceId, scheduleId) == null) {
            return java.util.Collections.emptyList();
        }
        return scheduleMapper.findRuns(scheduleId);
    }

    @Override
    public int runDue() {
        Date now = new Date();
        List<ScheduledTask> due = scheduleMapper.findDue(now);
        int fired = 0;
        for (ScheduledTask s : due) {
            ScheduledTaskRun run = new ScheduledTaskRun();
            run.setSpaceId(s.getSpaceId());
            run.setScheduleId(s.getId());
            try {
                if (s.getAssigneeId() != null) {
                    DigitalEmployee assignee = employeeMapper.findById(s.getAssigneeId());
                    if (assignee == null || assignee.archivedFlag()) {
                        throw new IllegalStateException("指派员工 #" + s.getAssigneeId()
                                + " 已归档或不存在，本次未生成任务，请改派后重试");
                    }
                }
                Task t = new Task();
                t.setTitle(s.getTaskTitle());
                t.setContent(s.getTaskContent());
                t.setRequiredSkill(s.getRequiredSkill());
                t.setPriority("中");
                // 生成的任务归属该定时任务所在的空间（Issue #64；原实现写死创建人 1 是 bug）
                Task created = taskService.create(t, s.getSpaceId());
                run.setTaskId(created.getId());
                if (s.getAssigneeId() != null) {
                    taskService.assign(s.getSpaceId(), created.getId(), s.getAssigneeId());
                    run.setResult("已生成任务 #" + created.getId() + "，指派给员工 #" + s.getAssigneeId());
                } else {
                    DispatchResultVO d = taskService.dispatch(s.getSpaceId(), created.getId());
                    run.setResult("已生成任务 #" + created.getId() + "，Router 派给" + d.getEmployeeName() + "（" + d.getReason() + "）");
                }
            } catch (Exception e) {
                run.setResult("生成失败：" + e.getMessage());
                log.warn("定时任务 #{} 触发失败：{}", s.getId(), e.getMessage());
            }
            scheduleMapper.insertRun(run);
            scheduleMapper.updateRunTimes(s.getId(), now, nextFrom(s.getCronExpr(), LocalDateTime.now()));
            fired++;
        }
        return fired;
    }
}
