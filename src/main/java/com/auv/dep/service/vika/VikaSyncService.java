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
     * 幂等：同一执行只有一次状态推进，步骤、留言与状态在同一事务提交。
     */
    void ingestChatResult(Integer taskId, VikaChatResult result);

    /** 一次同步回收的结果状态（Issue #282）：调用方凭此区分三态，不靠解析说明文字 */
    enum SyncState {
        /** 已回收 Vika 执行记录，任务转入待审核 */
        RECLAIMED,
        /** 仍在等待：Vika 侧暂无回复，或当前无需同步（未启用/无会话/不在执行阶段） */
        WAITING,
        /** 同步失败：网关不可达、会话标识不符或结果未保存；任务状态与原回执不变 */
        FAILED
    }

    /** 结构化同步结果：state 供程序判断，message 供人阅读（getter 供 JSON 序列化） */
    final class SyncResult {
        private final SyncState state;
        private final String message;

        public SyncResult(SyncState state, String message) {
            this.state = state;
            this.message = message;
        }

        public SyncState getState() { return state; }
        public String getMessage() { return message; }
    }

    /**
     * 回收单个任务的 Vika 执行记录：拉会话详情（消息级），有 assistant 回复则落库并推「待审核」。
     * 用于 chat 回合未回收（超时/中断）后的手动或定时对账。
     * @return 结构化同步结果（状态 + 说明），不抛异常
     */
    SyncResult syncTask(Integer taskId);
}
