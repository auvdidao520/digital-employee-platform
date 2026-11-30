package com.auv.dep.service.vika;

/**
 * Vika 执行记录回流服务（Issue #14）：把 Vika 侧的执行轨迹落进平台的
 * task_step / task_comment，并做状态对齐（执行完成 → 待审核）。
 * 落库后审核与绩效结算走平台既有路径，本服务不碰绩效引擎。
 */
public interface VikaSyncService {

    /** task_step.source 取值：平台内产生 */
    String SOURCE_PLATFORM = "平台";
    /** task_step.source 取值：从 Vika 同步回流 */
    String SOURCE_VIKA = "Vika 同步";

    /**
     * 把一次 chat 同步响应的事件与最终回复落库，并把任务推到「待审核」。
     * 幂等：任务已不在接单/执行阶段时直接跳过（靠状态门防重复落库）。
     */
    void ingestChatResult(Integer taskId, VikaChatResult result);

    /**
     * 回收单个任务的 Vika 执行记录：拉会话详情（消息级），有 assistant 回复则落库并推「待审核」。
     * 用于 chat 回合未回收（超时/中断）后的手动或定时对账。
     * @return 同步结果说明（成功/跳过原因/失败原因），不抛异常
     */
    String syncTask(Integer taskId);
}
