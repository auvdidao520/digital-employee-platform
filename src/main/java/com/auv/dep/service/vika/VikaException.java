package com.auv.dep.service.vika;

/** Vika（VikingBot Gateway）调用异常：网关不可达、非 2xx 响应或响应解析失败 */
public class VikaException extends RuntimeException {
    public VikaException(String message) {
        super(message);
    }

    public VikaException(String message, Throwable cause) {
        super(message, cause);
    }
}
