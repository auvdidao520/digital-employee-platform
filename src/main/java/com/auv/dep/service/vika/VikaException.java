package com.auv.dep.service.vika;

/** Vika（VikingBot Gateway）调用异常：网关不可达、非 2xx 响应或响应解析失败 */
public class VikaException extends RuntimeException {

    /** 网关返回的 HTTP 状态码；网络异常/超时/解析失败等无响应场景为 null（结果未知） */
    private final Integer httpStatus;

    public VikaException(String message) {
        super(message);
        this.httpStatus = null;
    }

    public VikaException(String message, Throwable cause) {
        super(message, cause);
        this.httpStatus = null;
    }

    public VikaException(String message, int httpStatus) {
        super(message);
        this.httpStatus = httpStatus;
    }

    public Integer getHttpStatus() {
        return httpStatus;
    }

    /**
     * 是否为网关明确拒绝（请求未入队、未执行）：4xx 表示请求在处理前被拒，
     * 但 408（请求超时，服务端可能已处理）与 409（冲突，可能已有执行在跑）
     * 结果不确定，不算明确拒绝，调用方不得据此解绑重发（Issue #395）。
     */
    public boolean isDefinitiveRejection() {
        return httpStatus != null && httpStatus >= 400 && httpStatus < 500
                && httpStatus != 408 && httpStatus != 409;
    }
}
