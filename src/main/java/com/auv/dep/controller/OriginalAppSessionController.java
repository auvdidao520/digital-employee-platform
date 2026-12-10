package com.auv.dep.controller;

import com.auv.dep.common.ApiResult;
import com.auv.dep.interceptor.LoginInterceptor;
import com.auv.dep.service.LeaderChatPeer;
import java.util.Collections;
import javax.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/** Read-only opt-in handoff for the co-located Node process; normal session interceptors still apply. */
@Controller
public class OriginalAppSessionController {
    private final LeaderChatPeer peer;

    public OriginalAppSessionController(LeaderChatPeer peer) { this.peer = peer; }

    @GetMapping("/api/internal/original-app/session")
    public ResponseEntity<ApiResult> currentSubject(HttpServletRequest request) {
        if (!peer.authorizes(request)) return denied();
        Object subject = request.getAttribute(LoginInterceptor.VERIFIED_OWNER_SUBJECT_ATTR);
        if (!request.isRequestedSessionIdFromCookie() || !(subject instanceof Integer) || (Integer) subject <= 0) {
            return denied();
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(ApiResult.ok(Collections.singletonMap("subject", subject)));
    }

    private static ResponseEntity<ApiResult> denied() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).cacheControl(CacheControl.noStore())
                .body(ApiResult.fail("不可用"));
    }
}
