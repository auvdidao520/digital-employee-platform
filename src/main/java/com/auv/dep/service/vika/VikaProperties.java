package com.auv.dep.service.vika;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Vika 接入配置（classpath:vika.properties，Issue #14）。
 * enabled=false 时适配层完全不介入，系统行为与未接入时一致。
 */
@Component
public class VikaProperties {

    @Value("${vika.enabled:false}")
    private boolean enabled;

    /** VikingBot Gateway 地址，如 http://127.0.0.1:18790 */
    @Value("${vika.base-url:http://127.0.0.1:18790}")
    private String baseUrl;

    /** Gateway token，下发时以 X-Gateway-Token 请求头发送；同机免 token 部署可为空 */
    @Value("${vika.api-key:}")
    private String apiKey;

    /** 定时同步间隔（秒） */
    @Value("${vika.sync-interval-seconds:60}")
    private int syncIntervalSeconds;

    /** 同步 chat 调用读超时（秒）：chat 阻塞到 Agent 执行结束 */
    @Value("${vika.chat-timeout-seconds:300}")
    private int chatTimeoutSeconds;

    public boolean isEnabled() { return enabled; }
    public String getBaseUrl() { return baseUrl; }
    public String getApiKey() { return apiKey; }
    public int getSyncIntervalSeconds() { return syncIntervalSeconds; }
    public int getChatTimeoutSeconds() { return chatTimeoutSeconds; }

    /** base-url 归一化：去掉末尾斜杠 */
    public String normalizedBaseUrl() {
        return baseUrl == null ? "" : baseUrl.replaceAll("/+$", "");
    }
}
