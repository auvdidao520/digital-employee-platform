package com.auv.dep.service.impl;

import com.auv.dep.common.TaskStateException;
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
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class ScheduleServiceImpl implements ScheduleService {

    private static final Logger log = LoggerFactory.getLogger(ScheduleServiceImpl.class);

    /**
     * cron 的墙钟时间固定按北京时间解释（Issue #378）：存储的 next_run_at 是时刻，
     * 计划与展示（ScheduledTask JSON 的 GMT+8）均为北京时间，不得随部署 JVM 时区漂移。
     */
    private static final ZoneId SCHEDULE_ZONE = ZoneId.of("Asia/Shanghai");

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
    @Autowired
    private PlatformTransactionManager transactionManager;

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
        normalize(s, null);
    }

    private void normalize(ScheduledTask s, ScheduledTask previous) {
        // 与普通建单一致（Issue #380）：全空格标题触发后会生成无标题工单，创建/更新统一拒绝
        if (s.getTaskTitle() == null || s.getTaskTitle().trim().isEmpty()) {
            throw new IllegalArgumentException("任务标题不能为空");
        }
        String preset = s.getPreset() == null ? "CUSTOM" : s.getPreset();
        if (PRESETS.containsKey(preset)) {
            s.setCronExpr(PRESETS.get(preset));
        }
        s.setPreset(preset);
        if (s.getEnabled() == null) {
            s.setEnabled(1);
        }
        // 同一个启用计划且频率不变时保留原待执行时间：仅改名称等字段不能跳过
        // 已到期、尚未执行的一次（Issue #263）；改频率或启停变化仍重算。
        boolean keepPendingRun = previous != null
                && Integer.valueOf(1).equals(previous.getEnabled())
                && Integer.valueOf(1).equals(s.getEnabled())
                && previous.getNextRunAt() != null
                && s.getCronExpr() != null
                && s.getCronExpr().equals(previous.getCronExpr());
        if (keepPendingRun) {
            parseCron(s.getCronExpr());
            s.setNextRunAt(previous.getNextRunAt());
        } else {
            setNextRun(s, Integer.valueOf(1).equals(s.getEnabled()));
        }
    }

    private void setNextRun(ScheduledTask schedule, boolean mustRun) {
        Date next = nextFrom(schedule.getCronExpr(), LocalDateTime.now(SCHEDULE_ZONE));
        if (mustRun && next == null) {
            throw new IllegalArgumentException("此规则没有下次执行时间，请检查日期后再启用");
        }
        schedule.setNextRunAt(next);
    }

    private CronExpression parseCron(String cron) {
        try {
            return CronExpression.parse(cron);
        } catch (IllegalArgumentException error) {
            throw new IllegalArgumentException("cron 表达式不合法：" + cron);
        }
    }

    private Date nextFrom(String cron, LocalDateTime base) {
        LocalDateTime next = parseCron(cron).next(base);
        return next == null ? null : Date.from(next.atZone(SCHEDULE_ZONE).toInstant());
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
        normalize(schedule, previous);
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
            // 已启用→已启用（旧页面重复 POST）保留原待执行时间，不能跳过
            // 已到期、尚未领取的一次（Issue #379，与 #263 编辑路径同理）；
            // 停用→启用、或已启用但 nextRunAt 为空（旧数据）才重算。
            boolean alreadyEnabledWithPendingRun = Integer.valueOf(1).equals(s.getEnabled())
                    && s.getNextRunAt() != null;
            if (!alreadyEnabledWithPendingRun) {
                setNextRun(s, true);
            }
        }
        s.setEnabled(enabled ? 1 : 0);
        scheduleMapper.update(s);
        return scheduleMapper.findById(id);
    }

    @Override
    public List<ScheduledTaskRun> runs(Integer spaceId, Integer scheduleId) {
        if (requireInSpace(spaceId, scheduleId) == null) {
            return java.util.Collections.emptyList();
        }
        reconcileRunReceipts();
        return scheduleMapper.findRuns(scheduleId);
    }

    /**
     * 迟到回执对账（Issue #430）：指派已持久化而最终回执写入短暂失败时，
     * 初始回执会一直停在「派单结果待核对」。刷新历史与每轮调度前凭原工单
     * 的负责人/状态补写（证据口径见 ScheduledTaskMapper.xml），不重建工单、
     * 不再次派单。对账本身失败只留日志，下一轮调度或刷新历史时重试，
     * 不得拖垮历史查询与到期调度。
     */
    private void reconcileRunReceipts() {
        try {
            int reconciled = scheduleMapper.reconcileRunReceipts();
            if (reconciled > 0) {
                log.info("定时任务迟到回执对账补写 {} 条", reconciled);
            }
        } catch (RuntimeException e) {
            log.warn("定时任务迟到回执对账失败，将在下轮调度或刷新历史时重试", e);
        }
    }

    @Override
    public int runDue() {
        reconcileRunReceipts();
        Date now = new Date();
        int fired = 0;
        TransactionTemplate tx = new TransactionTemplate(transactionManager);
        // 两段式（Issue #404）：先把本轮全部到期计划逐条领取、建工单、登记执行历史，
        // 再逐条派单。派单可能同步等待 Vika 长回复，若领取与派单交错在同一循环里，
        // 一条等回复就会堵住后面无关到期计划的登记与工单生成。领取仍走 claimDueRun
        // 的条件更新，同一计划同一触发点不会重复生成；派单语义与顺序不变。
        List<RunToDispatch> pendingDispatch = new java.util.ArrayList<>();
        for (ScheduledTask snapshot : scheduleMapper.findDue(now)) {
            RunToDispatch prepared;
            try {
                prepared = tx.execute(status -> prepareRun(snapshot, now));
            } catch (RuntimeException e) {
                // Nothing was committed for this occurrence. A later tick can retry it.
                log.warn("定时任务 #{} 未保存本次执行，将保留原触发时间", snapshot.getId(), e);
                continue;
            }
            if (prepared == null) continue;
            fired++;
            if (prepared.run.getTaskId() != null) pendingDispatch.add(prepared);
        }
        for (RunToDispatch prepared : pendingDispatch) {
            dispatchPreparedRun(prepared);
        }
        return fired;
    }

    private RunToDispatch prepareRun(ScheduledTask snapshot, Date firedAt) {
        ScheduledTask plan = requireInSpace(snapshot.getSpaceId(), snapshot.getId());
        if (plan == null || !Integer.valueOf(1).equals(plan.getEnabled())
                || plan.getNextRunAt() == null || plan.getNextRunAt().after(firedAt)) return null;
        Date next = nextFrom(plan.getCronExpr(), firedAt.toInstant().atZone(SCHEDULE_ZONE).toLocalDateTime());
        if (scheduleMapper.claimDueRun(plan.getSpaceId(), plan.getId(), plan.getNextRunAt(), firedAt, next) != 1) {
            return null;
        }

        ScheduledTaskRun run = new ScheduledTaskRun();
        run.setSpaceId(plan.getSpaceId());
        run.setScheduleId(plan.getId());
        if (plan.getAssigneeId() != null) {
            DigitalEmployee assignee = employeeMapper.findById(plan.getAssigneeId());
            if (assignee == null || assignee.archivedFlag() || !plan.getSpaceId().equals(assignee.getSpaceId())) {
                run.setResult("指派员工已归档或不存在，本次未生成任务，请改派后重试");
                scheduleMapper.insertRun(run);
                return new RunToDispatch(run, null);
            }
        }
        Task task = new Task();
        task.setTitle(plan.getTaskTitle());
        task.setContent(plan.getTaskContent());
        task.setRequiredSkill(plan.getRequiredSkill());
        task.setPriority("中");
        Task created = taskService.create(task, plan.getSpaceId());
        run.setTaskId(created.getId());
        run.setResult("已生成任务 #" + created.getId() + "，派单结果待核对");
        scheduleMapper.insertRun(run);
        return new RunToDispatch(run, plan.getAssigneeId());
    }

    private void dispatchPreparedRun(RunToDispatch prepared) {
        // TaskService dispatch can call Vika; never hold the SQLite write lock for it.
        ScheduledTaskRun run = prepared.run;
        String prefix = "已生成任务 #" + run.getTaskId() + "，";
        try {
            if (prepared.assigneeId != null) {
                // assign 返回 Vika 下发后重读的实际工单（Issue #421）：明确拒绝时
                // 工单已退回待派发（#395），回执必须按实际状态写，不能按最初
                // 选中的员工无条件写已指派。超时未知时工单仍绑定员工，仍写已指派。
                Task assigned = taskService.assign(run.getSpaceId(), run.getTaskId(), prepared.assigneeId);
                run.setResult(dispatchOutcome(prefix, assigned, prepared.assigneeId,
                        "已指派给员工 #" + prepared.assigneeId,
                        "指派员工 #" + prepared.assigneeId + " 派单被拒绝，工单已退回待派发"));
            } else {
                DispatchResultVO result = taskService.dispatch(run.getSpaceId(), run.getTaskId());
                // Router 结果只是选人结果，Vika 下发在其后同步执行（Issue #421）：
                // 明确拒绝同样退回待派发，须重读实际工单再写回执，与显式指派同口径。
                Task actual = taskService.detail(run.getSpaceId(), run.getTaskId()).getTask();
                run.setResult(dispatchOutcome(prefix, actual, result.getEmployeeId(),
                        "Router 已分配给 " + result.getEmployeeName() + "（" + result.getReason() + "）",
                        "Router 分配给 " + result.getEmployeeName() + " 后派单被拒绝，工单已退回待派发"));
            }
        } catch (RuntimeException e) {
            run.setResult(prefix + "派单未确认，请从工单列表核对"
                    + (e instanceof TaskStateException ? "：" + e.getMessage() : ""));
            log.warn("定时任务 #{} 已生成工单，派单未确认", run.getScheduleId(), e);
        }
        try {
            scheduleMapper.updateRunResult(run);
        } catch (RuntimeException e) {
            // The initial receipt and task were committed together. Do not recreate the task.
            log.warn("定时任务 #{} 已生成工单，未能更新派单回执", run.getScheduleId(), e);
        }
    }

    /**
     * 按派单后工单的实际状态拼回执（Issue #421）：仍绑定选中的员工且已离开
     * 待派发才写成功文案；退回待派发且负责人为空是 Vika 明确拒绝（#395），
     * 如实写被拒绝；其余（并发转交等）不冒认，提示从工单列表核对。
     */
    private static String dispatchOutcome(String prefix, Task actual, Integer selectedEmployeeId,
                                          String successText, String rejectedText) {
        if (actual != null && "待派发".equals(actual.getStatus()) && actual.getAssigneeId() == null) {
            return prefix + rejectedText;
        }
        if (actual != null && selectedEmployeeId != null
                && selectedEmployeeId.equals(actual.getAssigneeId())
                && !"待派发".equals(actual.getStatus())) {
            return prefix + successText;
        }
        return prefix + "派单结果已变化，请从工单列表核对"
                + (actual == null ? "" : "（当前状态：" + actual.getStatus() + "）");
    }

    private static final class RunToDispatch {
        private final ScheduledTaskRun run;
        private final Integer assigneeId;

        private RunToDispatch(ScheduledTaskRun run, Integer assigneeId) {
            this.run = run;
            this.assigneeId = assigneeId;
        }
    }
}
