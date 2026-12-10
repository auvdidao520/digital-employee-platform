package com.auv.dep.service;

import com.auv.dep.common.ApiResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;

import javax.servlet.http.HttpServletRequest;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.PosixFilePermission;
import java.security.MessageDigest;
import java.util.Enumeration;
import java.util.Set;
import java.util.regex.Pattern;

/** Co-located, opt-in relay for fixed leader chat and attachment paths. */
@Service
public class LeaderChatPeer {
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");
    private static final Pattern SESSION = Pattern.compile("[A-Za-z0-9_.-]{16,128}");
    private static final int MAX_REPLY = 8 * 1024 * 1024;
    private static final int MAX_FILE = 5 * 1024 * 1024;
    private static final int MAX_UPLOAD = MAX_FILE + 4096;
    private static final Pattern FILE_ID = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private final int port;
    private final String token;
    private final ObjectMapper mapper = new ObjectMapper();

    public LeaderChatPeer(@Value("${dep.leader.peer-port:0}") int port,
                          @Value("${dep.leader.peer-token-file:}") String tokenFile) {
        if (port != 0 && (port < 1024 || port > 65535)) {
            throw new IllegalArgumentException("Invalid local leader peer port");
        }
        this.port = port;
        this.token = loadToken(tokenFile);
    }

    private static String loadToken(String tokenFile) {
        if (tokenFile.isEmpty()) return System.getenv("DEP_ORIGINAL_SESSION_PEER_TOKEN");
        try {
            Path path = Paths.get(tokenFile);
            if (!path.isAbsolute() || !Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                    || !path.equals(path.toRealPath()) || Files.size(path) > 48) return null;
            Set<PosixFilePermission> perms = Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS);
            for (PosixFilePermission perm : perms) {
                if (perm != PosixFilePermission.OWNER_READ && perm != PosixFilePermission.OWNER_WRITE) return null;
            }
            return new String(Files.readAllBytes(path), StandardCharsets.US_ASCII).trim();
        } catch (IOException | RuntimeException ex) {
            return null;
        }
    }

    public boolean enabled() { return port != 0; }

    public boolean authorizes(HttpServletRequest request) {
        if (!"127.0.0.1".equals(request.getRemoteAddr()) || token == null || !TOKEN.matcher(token).matches()) return false;
        Enumeration<String> headers = request.getHeaders("Authorization");
        if (headers == null || !headers.hasMoreElements()) return false;
        String supplied = headers.nextElement();
        return !headers.hasMoreElements() && MessageDigest.isEqual(
                ("Bearer " + token).getBytes(StandardCharsets.US_ASCII),
                supplied.getBytes(StandardCharsets.UTF_8));
    }

    public ResponseEntity<?> relay(HttpServletRequest request, Object payload) {
        String session = checkedSession(request);
        if (session == null) return error(HttpStatus.UNAUTHORIZED, "请重新登录。");
        if (!enabled() || token == null || !TOKEN.matcher(token).matches()) {
            return error(HttpStatus.SERVICE_UNAVAILABLE, "数字领导暂不可用，请稍后再试。");
        }
        HttpURLConnection connection = null;
        try {
            connection = openPeer(session, request, "/api/chat/leader", payload == null ? "GET" : "POST");
            connection.setRequestProperty("Accept", MediaType.APPLICATION_JSON_VALUE);
            if (payload != null) {
                byte[] bytes = mapper.writeValueAsBytes(payload);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(bytes); }
            }
            int status = connection.getResponseCode();
            if (status != 200 && status != 400 && status != 401 && status != 403 && status != 409
                    && status != 413 && status != 415 && status != 503) {
                return error(HttpStatus.SERVICE_UNAVAILABLE, "数字领导暂不可用，请稍后再试。");
            }
            try (InputStream in = status == 200 ? connection.getInputStream() : connection.getErrorStream()) {
                if (in == null || connection.getContentType() == null
                        || !connection.getContentType().startsWith("application/json")) {
                    return error(HttpStatus.SERVICE_UNAVAILABLE, "数字领导暂不可用，请稍后再试。");
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) != -1;) {
                    if (out.size() + n > MAX_REPLY) return error(HttpStatus.SERVICE_UNAVAILABLE, "回复过大，暂无法显示。");
                    out.write(buf, 0, n);
                }
                return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
                        .contentType(MediaType.APPLICATION_JSON).body(mapper.readTree(out.toByteArray()));
            }
        } catch (IOException | RuntimeException ex) {
            // A transport failure is never a retry, a legacy enqueue, or a confirmed reply.
            return error(HttpStatus.SERVICE_UNAVAILABLE, "数字领导暂不可用，请稍后再试。");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    public ResponseEntity<?> relayAttachment(HttpServletRequest request, String id) {
        String session = checkedSession(request);
        if (session == null) return error(HttpStatus.UNAUTHORIZED, "请重新登录。");
        if (!enabled() || token == null || !TOKEN.matcher(token).matches()) {
            return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
        }
        if (id != null && !FILE_ID.matcher(id).matches()) return error(HttpStatus.NOT_FOUND, "附件不存在。");
        boolean upload = "POST".equals(request.getMethod());
        if (upload && request.getContentLengthLong() > MAX_UPLOAD) {
            return error(HttpStatus.PAYLOAD_TOO_LARGE, "每个附件最多 5 MiB。");
        }
        HttpURLConnection connection = null;
        try {
            byte[] body = null;
            String type = request.getContentType();
            if (upload) {
                if (type == null || type.length() > 256 || !type.regionMatches(true, 0, "multipart/form-data;", 0, 20)) {
                    return error(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "请选择文件上传。");
                }
                try (InputStream input = request.getInputStream()) { body = bounded(input, MAX_UPLOAD); }
                if (body == null) return error(HttpStatus.PAYLOAD_TOO_LARGE, "每个附件最多 5 MiB。");
            }
            connection = openPeer(session, request, "/api/attachments" + (id == null ? "" : "/" + id), upload ? "POST" : "GET");
            if (upload) {
                connection.setRequestProperty("Content-Type", type);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            }
            int status = connection.getResponseCode();
            boolean file = !upload && id != null && status == 200;
            String responseType = connection.getContentType();
            if (responseType == null || (file ? !MediaType.APPLICATION_OCTET_STREAM_VALUE.equals(responseType)
                    : !responseType.startsWith(MediaType.APPLICATION_JSON_VALUE))) {
                return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
            }
            if (status != 200 && status != 201 && status != 400 && status != 401 && status != 403
                    && status != 404 && status != 413 && status != 415 && status != 503 && status != 507) {
                return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
            }
            try (InputStream input = status < 400 ? connection.getInputStream() : connection.getErrorStream()) {
                byte[] bytes = input == null ? null : bounded(input, file ? MAX_FILE : 256 * 1024);
                if (bytes == null) return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
                ResponseEntity.BodyBuilder response = ResponseEntity.status(status)
                        .cacheControl(CacheControl.noStore())
                        .header("X-Content-Type-Options", "nosniff")
                        .header("Content-Security-Policy", "default-src 'none'; sandbox");
                if (file) {
                    String disposition = connection.getHeaderField("Content-Disposition");
                    if (disposition == null || !disposition.startsWith("attachment; filename*=UTF-8''")) {
                        return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
                    }
                    return response.contentType(MediaType.APPLICATION_OCTET_STREAM)
                            .header("Content-Disposition", disposition).body(bytes);
                }
                return response.contentType(MediaType.APPLICATION_JSON).body(bytes);
            }
        } catch (IOException | RuntimeException ex) {
            return error(HttpStatus.SERVICE_UNAVAILABLE, "附件服务暂不可用。");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static byte[] bounded(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int n; (n = in.read(buffer)) != -1;) {
            if (out.size() + n > limit) return null;
            out.write(buffer, 0, n);
        }
        return out.toByteArray();
    }

    private static String checkedSession(HttpServletRequest request) {
        String session = request.getRequestedSessionId();
        return session != null && request.isRequestedSessionIdFromCookie() && request.isRequestedSessionIdValid()
                && SESSION.matcher(session).matches() ? session : null;
    }

    private HttpURLConnection openPeer(String session, HttpServletRequest request, String path, String method) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://127.0.0.1:" + port + path).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(1500);
        connection.setReadTimeout(8500);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Authorization", "Bearer " + token);
        connection.setRequestProperty("Cookie", "JSESSIONID=" + session);
        Enumeration<String> origins = request.getHeaders("Origin");
        if (origins != null && origins.hasMoreElements()) {
            String origin = origins.nextElement();
            if (!origins.hasMoreElements()) connection.setRequestProperty("X-Dep-Original-Origin", origin);
        }
        return connection;
    }

    private static ResponseEntity<ApiResult> error(HttpStatus status, String message) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(ApiResult.fail(message));
    }
}
