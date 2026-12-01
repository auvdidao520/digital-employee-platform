import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Phase-1 connectivity proof for Issue #74: a plain JDK program calls the
 * DeepEval evaluation service over HTTP and verifies the structured result
 * field by field (parsed JSON, not substring matching).
 *
 * Written against Java 8 (the platform's compile target): HttpURLConnection
 * only — no java.net.http.HttpClient (JDK 11), no text blocks (JDK 15).
 * The JSON parser below is a minimal self-contained reader, sufficient for
 * this service's responses; it is smoke tooling, not a general JSON library.
 *
 * It does NOT touch any SSM business code, task state, or performance data.
 * The payload mirrors fixtures/cases.json case "coding-fix-good".
 *
 * Usage: java EvalServiceSmoke [baseUrl]   (default http://127.0.0.1:8091)
 * Exit code 0 = smoke passed; 1 = mismatch/failure (details on stdout).
 */
public class EvalServiceSmoke {

    public static void main(String[] args) throws Exception {
        String base = args.length > 0 ? args[0] : "http://127.0.0.1:8091";

        // 1) health
        Response health = http("GET", base + "/health", null);
        System.out.println("GET /health -> HTTP " + health.status);
        System.out.println(health.body);
        require(health.status == 200, "health status");
        Map<String, Object> healthJson = asObject(Json.parse(health.body), "health root");
        require(num(healthJson, "code") == 0.0, "health code == 0");
        Map<String, Object> healthData = asObject(healthJson.get("data"), "health data");
        require("dep-eval-service".equals(str(healthData, "service")), "health service name");
        require("4.3.6".equals(str(healthData, "deepeval_version")),
                "health reports deepeval 4.3.6");
        require(healthData.get("judge_configured") instanceof Boolean,
                "health judge_configured is boolean");
        List<Object> known = asList(healthData.get("known_metrics"), "health known_metrics");
        require(known.contains("tool_correctness"), "health known_metrics has tool_correctness");

        // 2) evaluate the good fixture with deterministic metrics only,
        //    so the smoke needs no judge credentials.
        String payload =
                "{"
                + "\"task_ref\": \"fixture-coding-fix-good\","
                + "\"input\": \"修复登录接口在用户不存在时抛出的空指针异常，并补充单元测试覆盖该场景。\","
                + "\"actual_output\": \"根因：登录服务未对按用户名查询的空结果判空即解引用。已在解引用前增加判空并返回明确的未注册提示；新增单元测试覆盖用户不存在场景，全部通过。\","
                + "\"expected_output\": \"根因：登录服务未对按用户名查询的空结果判空即解引用。已在解引用前增加判空并返回明确的未注册提示；新增单元测试覆盖用户不存在场景，全部通过。\","
                + "\"expected_patterns\": [\".*单元测试覆盖用户不存在场景.*\", \".*全部通过.*\"],"
                + "\"tools_called\": [{\"name\": \"read_file\"}, {\"name\": \"apply_patch\"}, {\"name\": \"run_tests\"}],"
                + "\"expected_tools\": [{\"name\": \"read_file\"}, {\"name\": \"apply_patch\"}, {\"name\": \"run_tests\"}],"
                + "\"metrics\": [\"tool_correctness\", \"exact_match\", \"pattern_match\"]"
                + "}";
        Response eval = http("POST", base + "/evaluate", payload);
        System.out.println("POST /evaluate -> HTTP " + eval.status);
        System.out.println(eval.body);
        require(eval.status == 200, "evaluate status");
        Map<String, Object> evalJson = asObject(Json.parse(eval.body), "evaluate root");
        require(num(evalJson, "code") == 0.0, "evaluate code == 0");
        Map<String, Object> data = asObject(evalJson.get("data"), "evaluate data");
        require("completed".equals(str(data, "status")), "evaluation status completed");
        require("fixture-coding-fix-good".equals(str(data, "task_ref")), "task_ref echoed");

        List<Object> results = asList(data.get("results"), "evaluate results");
        require(results.size() == 4,
                "4 results (tool_correctness, exact_match, 2x pattern_match), got " + results.size());
        Map<String, Object> byKey = new LinkedHashMap<String, Object>();
        List<Map<String, Object>> patternResults = new ArrayList<Map<String, Object>>();
        for (Object r : results) {
            Map<String, Object> result = asObject(r, "result entry");
            String key = str(result, "metric_key");
            require("completed".equals(str(result, "status")),
                    "result " + key + " status completed");
            require("deterministic".equals(str(result, "kind")),
                    "result " + key + " kind deterministic");
            require("4.3.6".equals(str(result, "deepeval_version")),
                    "result " + key + " deepeval_version 4.3.6");
            require(num(result, "score") == 1.0,
                    "result " + key + " score 1.0 for the good fixture");
            if (key != null && key.startsWith("pattern_match")) {
                patternResults.add(result);
            } else {
                byKey.put(key, result);
            }
        }
        require(byKey.containsKey("tool_correctness"), "tool_correctness present");
        require("ToolCorrectnessMetric".equals(
                str(asObject(byKey.get("tool_correctness"), "tc"), "metric")),
                "tool_correctness metric class name");
        require(byKey.containsKey("exact_match"), "exact_match present");
        require("ExactMatchMetric".equals(
                str(asObject(byKey.get("exact_match"), "em"), "metric")),
                "exact_match metric class name");
        require(patternResults.size() == 2, "two pattern_match results");

        System.out.println("SMOKE PASSED: Java 8 client reached the DeepEval service "
                + "and verified structured, framework-produced results field by field.");
    }

    // ---- HTTP (Java 8) ----------------------------------------------------

    private static final class Response {
        final int status;
        final String body;
        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static Response http(String method, String url, String jsonBody) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(5000);
        conn.setReadTimeout(60000);
        if (jsonBody != null) {
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Content-Length", String.valueOf(bytes.length));
            OutputStream out = conn.getOutputStream();
            try {
                out.write(bytes);
            } finally {
                out.close();
            }
        }
        int status = conn.getResponseCode();
        InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(in, StandardCharsets.UTF_8));
            try {
                char[] buf = new char[4096];
                int n;
                while ((n = reader.read(buf)) != -1) {
                    sb.append(buf, 0, n);
                }
            } finally {
                reader.close();
            }
        }
        conn.disconnect();
        return new Response(status, sb.toString());
    }

    // ---- typed accessors over parsed JSON ---------------------------------

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asObject(Object v, String label) {
        require(v instanceof Map, label + " is a JSON object");
        return (Map<String, Object>) v;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> asList(Object v, String label) {
        require(v instanceof List, label + " is a JSON array");
        return (List<Object>) v;
    }

    private static String str(Map<String, Object> map, String key) {
        Object v = map.get(key);
        return v instanceof String ? (String) v : null;
    }

    private static double num(Map<String, Object> map, String key) {
        Object v = map.get(key);
        require(v instanceof Number, "field '" + key + "' is a number");
        return ((Number) v).doubleValue();
    }

    private static void require(boolean condition, String label) {
        if (!condition) {
            System.out.println("SMOKE FAILED at: " + label);
            System.exit(1);
        }
    }

    // ---- minimal JSON parser (smoke tooling only) --------------------------

    static final class Json {
        private final String s;
        private int pos;

        private Json(String s) {
            this.s = s;
        }

        static Object parse(String text) {
            Json p = new Json(text);
            p.ws();
            Object v = p.value();
            p.ws();
            if (p.pos != p.s.length()) {
                throw new IllegalArgumentException("trailing characters at " + p.pos);
            }
            return v;
        }

        private void ws() {
            while (pos < s.length() && Character.isWhitespace(s.charAt(pos))) {
                pos++;
            }
        }

        private Object value() {
            if (pos >= s.length()) {
                throw new IllegalArgumentException("unexpected end of input");
            }
            char c = s.charAt(pos);
            if (c == '{') {
                return object();
            }
            if (c == '[') {
                return array();
            }
            if (c == '"') {
                return string();
            }
            if (c == 't' || c == 'f') {
                return bool();
            }
            if (c == 'n') {
                literal("null");
                return null;
            }
            return number();
        }

        private Map<String, Object> object() {
            Map<String, Object> map = new LinkedHashMap<String, Object>();
            pos++; // {
            ws();
            if (peek('}')) {
                pos++;
                return map;
            }
            while (true) {
                ws();
                String key = string();
                ws();
                expect(':');
                ws();
                map.put(key, value());
                ws();
                if (peek(',')) {
                    pos++;
                    continue;
                }
                expect('}');
                return map;
            }
        }

        private List<Object> array() {
            List<Object> list = new ArrayList<Object>();
            pos++; // [
            ws();
            if (peek(']')) {
                pos++;
                return list;
            }
            while (true) {
                ws();
                list.add(value());
                ws();
                if (peek(',')) {
                    pos++;
                    continue;
                }
                expect(']');
                return list;
            }
        }

        private String string() {
            expect('"');
            StringBuilder sb = new StringBuilder();
            while (pos < s.length()) {
                char c = s.charAt(pos++);
                if (c == '"') {
                    return sb.toString();
                }
                if (c == '\\') {
                    char e = s.charAt(pos++);
                    switch (e) {
                        case '"': sb.append('"'); break;
                        case '\\': sb.append('\\'); break;
                        case '/': sb.append('/'); break;
                        case 'b': sb.append('\b'); break;
                        case 'f': sb.append('\f'); break;
                        case 'n': sb.append('\n'); break;
                        case 'r': sb.append('\r'); break;
                        case 't': sb.append('\t'); break;
                        case 'u':
                            sb.append((char) Integer.parseInt(s.substring(pos, pos + 4), 16));
                            pos += 4;
                            break;
                        default:
                            throw new IllegalArgumentException("bad escape: \\" + e);
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new IllegalArgumentException("unterminated string");
        }

        private Boolean bool() {
            if (s.startsWith("true", pos)) {
                pos += 4;
                return Boolean.TRUE;
            }
            if (s.startsWith("false", pos)) {
                pos += 5;
                return Boolean.FALSE;
            }
            throw new IllegalArgumentException("bad literal at " + pos);
        }

        private void literal(String lit) {
            if (!s.startsWith(lit, pos)) {
                throw new IllegalArgumentException("bad literal at " + pos);
            }
            pos += lit.length();
        }

        private Double number() {
            int start = pos;
            while (pos < s.length() && "-+0123456789.eE".indexOf(s.charAt(pos)) >= 0) {
                pos++;
            }
            if (start == pos) {
                throw new IllegalArgumentException("bad value at " + pos);
            }
            return Double.valueOf(s.substring(start, pos));
        }

        private boolean peek(char c) {
            return pos < s.length() && s.charAt(pos) == c;
        }

        private void expect(char c) {
            if (!peek(c)) {
                throw new IllegalArgumentException("expected '" + c + "' at " + pos);
            }
            pos++;
        }
    }
}
