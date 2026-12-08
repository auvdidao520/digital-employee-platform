package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.interceptor.LoginInterceptor;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Enumeration;
import javax.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/** Read-only opt-in handoff for the co-located Node process; normal session interceptors still apply. */
@Controller
public class OriginalAppSessionController {
    private static final String TOKEN_ENV = "DEP_ORIGINAL_SESSION_PEER_TOKEN";

    @GetMapping("/api/internal/original-app/session")
    public ResponseEntity<ApiResult> currentSubject(HttpServletRequest request) {
        String token = System.getenv(TOKEN_ENV);
        if (token == null || !token.matches("[A-Za-z0-9_-]{43}") ||
                !"127.0.0.1".equals(request.getRemoteAddr()) || !hasPeerCredential(request, token)) {
            return denied();
        }
        Object subject = request.getAttribute(LoginInterceptor.VERIFIED_OWNER_SUBJECT_ATTR);
        if (!request.isRequestedSessionIdFromCookie() || !(subject instanceof Integer) || (Integer) subject <= 0) {
            return denied();
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(ApiResult.ok(Collections.singletonMap("subject", subject)));
    }

    private static boolean hasPeerCredential(HttpServletRequest request, String token) {
        Enumeration<String> headers = request.getHeaders("Authorization");
        if (headers == null || !headers.hasMoreElements()) return false;
        String supplied = headers.nextElement();
        return !headers.hasMoreElements() && MessageDigest.isEqual(
                ("Bearer " + token).getBytes(StandardCharsets.US_ASCII),
                supplied.getBytes(StandardCharsets.UTF_8));
    }

    private static ResponseEntity<ApiResult> denied() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).cacheControl(CacheControl.noStore())
                .body(ApiResult.fail("不可用"));
    }
}
