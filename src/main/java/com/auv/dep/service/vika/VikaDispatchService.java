package com.auv.dep.service.vika;

import com.auv.dep.entity.Task;

/**
 * Vika 下发服务（Issue #14）：Router 派单完成后，若得单员工绑定了 Vika 实例，
 * 把任务经 VikingBot Gateway 的 Chat API 真实下发执行，并回收结果。
 */
public interface VikaDispatchService {

    /**
     * 派单后钩子：在 Router 派单事务已提交后调用。
     * 以下情形直接跳过（任务走平台内模拟流转，行为与未接入时一致）：
     * vika.enabled=false、员工未绑定 vika_instance。
     * Vika 不可达或执行调用失败时不抛异常、不影响派单结果：失败留痕，
     * 未回收的回合由 VikaSyncService 定时/手动同步对账。
     */
    void tryDispatch(Integer taskId);

    /** 下发指定的已提交执行轮次，不能替换更新一轮。 */
    void tryDispatchAttempt(Task expected);
}
