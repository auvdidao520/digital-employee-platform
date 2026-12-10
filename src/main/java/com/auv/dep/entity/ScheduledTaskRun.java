package com.auv.dep.entity;

import com.fasterxml.jackson.annotation.JsonFormat;

import java.util.Date;

/** 定时任务执行历史（总纲 #32 PR-B），对应 scheduled_task_run 表 */
public class ScheduledTaskRun {
    private Integer id;
    /** 所属个人空间标识（Issue #64）：空间 = 空间主人账号，spaceId 即 sys_user.id */
    private Integer spaceId;
    private Integer scheduleId;
    /** 本次触发生成的任务 ID；生成失败时为空 */
    private Integer taskId;
    @JsonFormat(pattern = "yyyy-MM-dd HH:mm:ss", timezone = "GMT+8")
    private Date runTime;
    /** 结果说明：派单结果或失败原因 */
    private String result;

    public Integer getId() { return id; }
    public void setId(Integer id) { this.id = id; }
    public Integer getScheduleId() { return scheduleId; }
    public void setScheduleId(Integer scheduleId) { this.scheduleId = scheduleId; }
    public Integer getTaskId() { return taskId; }
    public void setTaskId(Integer taskId) { this.taskId = taskId; }
    public Date getRunTime() { return runTime; }
    public void setRunTime(Date runTime) { this.runTime = runTime; }
    public String getResult() { return result; }
    public void setResult(String result) { this.result = result; }
    public Integer getSpaceId() { return spaceId; }
    public void setSpaceId(Integer spaceId) { this.spaceId = spaceId; }
}
