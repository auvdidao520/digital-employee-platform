package com.auv.dep.common;

/** 接口统一返回结构（契约 v1）：{code, msg, data}，code=0 表示成功 */
public class ApiResult {
    private int code;
    private String msg;
    private Object data;

    public ApiResult() {}

    public ApiResult(int code, String msg, Object data) {
        this.code = code;
        this.msg = msg;
        this.data = data;
    }

    public static ApiResult ok(Object data) {
        return new ApiResult(0, "success", data);
    }

    public static ApiResult ok() {
        return new ApiResult(0, "success", null);
    }

    public static ApiResult fail(String msg) {
        return new ApiResult(1, msg, null);
    }

    public int getCode() { return code; }
    public void setCode(int code) { this.code = code; }
    public String getMsg() { return msg; }
    public void setMsg(String msg) { this.msg = msg; }
    public Object getData() { return data; }
    public void setData(Object data) { this.data = data; }
}
