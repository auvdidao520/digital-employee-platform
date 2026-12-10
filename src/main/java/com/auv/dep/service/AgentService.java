package com.auv.dep.service;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.AgentTaskContext;
import com.auv.dep.entity.DigitalEmployee;
import com.auv.dep.entity.Task;
import com.auv.dep.vo.AgentConsoleVO;
import com.auv.dep.vo.AgentTestRunVO;

import java.util.List;

/**
 * 智能体管理（Issue #24）：配置读写、控制台聚合、执行上下文快照与容量校验。
 * 数字员工即一个 OVSA 智能体；配置经本服务进入 Router 派单、手动指派与 Vika 下发。
 * 空间隔离（Issue #64）：面向接口的方法带 spaceId 并在入口校验员工归属，
 * 员工不存在或不属于该空间按「不存在」处理；内部流转方法以已校验的实体为准。
 */
public interface AgentService {

    /** 智能体列表（档案已含推导状态与任务计数，附当前配置） */
    List<AgentConsoleVO> listAgents(Integer spaceId);

    /** 控制台聚合：档案 + 配置 + 任务 + 绩效摘要；员工不存在返回 null */
    AgentConsoleVO console(Integer spaceId, Integer employeeId);

    /** 读配置：无记录时按岗位生成默认配置并落库（存量员工自动补齐） */
    AgentConfig configOf(Integer spaceId, Integer employeeId);

    /** 保存配置（校验范围与工具目录），返回保存后的配置 */
    AgentConfig saveConfig(Integer spaceId, Integer employeeId, AgentConfig config);

    /** 启停切换：停用写入员工状态基线，启用恢复为空闲基线（展示状态仍由任务推导） */
    boolean setEnabled(Integer spaceId, Integer employeeId, boolean enabled);

    /** 容量校验：未停用且并发/今日已分配都未触顶才可再接一单（校验时排除指定任务自身） */
    boolean isAvailable(DigitalEmployee employee, Integer excludeTaskId);

    /**
     * 按当前配置为「任务 → 智能体」生成执行上下文快照（只构建与校验，不落库）。
     * 超并发/每日上限或智能体已停用时抛 IllegalStateException。
     */
    AgentTaskContext prepareContext(Task task, DigitalEmployee employee, String dispatchMode);

    /** 落库快照（同任务先删后插，保证转交后只有最新一份）并写一条 task_step 配置快照留痕 */
    AgentTaskContext saveContext(AgentTaskContext context);

    /** 手动指派的原子段：生成快照 + 更新任务负责人/状态 + 落快照与留痕（同一事务） */
    AgentTaskContext assignAtomically(Task task, DigitalEmployee employee);

    /** 某任务的执行上下文快照，无则 null */
    AgentTaskContext contextOfTask(Integer taskId);

    /** 控制台测试运行：平台内模拟，不落任务、不调用真实模型/Vika */
    AgentTestRunVO testRun(Integer spaceId, Integer employeeId, String input);
}
