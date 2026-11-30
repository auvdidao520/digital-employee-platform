package com.auv.dep.controller.advice;

import com.auv.dep.common.ApiResult;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseBody;

import javax.servlet.http.HttpServletRequest;

/**
 * 业务接口统一异常收口（Issue #53）：接口契约 v1 要求 /api/** 一律返回 {code, msg, data}。
 * 此前各 Controller 各自 try/catch，漏捕的异常穿透为容器 500 HTML 页，前端按 JSON 解析再抛错。
 * 口径：
 * - IllegalArgumentException / IllegalStateException 视为业务错误，msg 直接回给调用方；
 * - 其余未预期异常只回通用提示并记日志，不把内部细节泄漏给前端；
 * - 仅作用于 /api/** 路径；页面导航（非 /api）保持容器原有行为，不在此吞异常。
 * 拦截器层（登录、运营隔离、会话失效）的响应在进入 Controller 前已产生，不受本收口影响。
 */
@ControllerAdvice
public class GlobalApiExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalApiExceptionHandler.class);

    private boolean isApi(HttpServletRequest request) {
        String uri = request.getRequestURI();
        String ctx = request.getContextPath();
        if (ctx != null && !ctx.isEmpty() && uri.startsWith(ctx)) {
            uri = uri.substring(ctx.length());
        }
        return uri.startsWith("/api/");
    }

    @ExceptionHandler({IllegalArgumentException.class, IllegalStateException.class})
    @ResponseBody
    public ApiResult handleBusiness(RuntimeException e, HttpServletRequest request) {
        if (!isApi(request)) {
            throw e;
        }
        return ApiResult.fail(e.getMessage());
    }

    @ExceptionHandler(Exception.class)
    @ResponseBody
    public ApiResult handleUnexpected(Exception e, HttpServletRequest request) throws Exception {
        if (!isApi(request)) {
            throw e;
        }
        log.error("接口未捕获异常 {} {}", request.getMethod(), request.getRequestURI(), e);
        return ApiResult.fail("系统处理失败，请稍后重试");
    }
}
