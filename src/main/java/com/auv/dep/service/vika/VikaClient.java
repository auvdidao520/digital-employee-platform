package com.auv.dep.service.vika;

/**
 * Vika（VikingBot Gateway）客户端抽象：只包含本平台用到的两个能力——
 * 下发（建会话 + 同步 chat）与拉记录（查会话详情）。
 *
 * 对接面全部来自 OVSA 真实代码（调研结论见 Issue #14 评论）：
 * 路由在 bot/vikingbot/channels/openapi.py，挂载前缀 /bot/v1；
 * 字段模型在 bot/vikingbot/channels/openapi_models.py。
 * OVSA 没有专门的「提交任务」API，任务即会话消息：chat 同步响应返回时执行已结束，
 * 响应中的 events 即执行轨迹。
 */
public interface VikaClient {

    /** GET /bot/v1/health：网关可达且健康返回 true（任何异常都视为不可达，不抛） */
    boolean health();

    /**
     * POST /bot/v1/sessions：为某 Vika 实例（user_id = 员工绑定的 vika_instance）建会话。
     * @return 服务端生成的 session_id
     */
    String createSession(String userId);

    /**
     * POST /bot/v1/chat：同步下发一条消息（任务），阻塞到 Agent 执行结束。
     * @param sessionId 会话 ID（createSession 返回）
     * @param userId    Vika 实例标识（员工绑定的 vika_instance）
     * @param message   任务内容文本
     */
    VikaChatResult chat(String sessionId, String userId, String message);

    /** GET /bot/v1/sessions/{id}：拉取会话全量消息，用于 chat 回合未回收时的对账补落库 */
    VikaSessionDetail getSession(String sessionId);
}
