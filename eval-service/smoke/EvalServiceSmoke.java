import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/**
 * Phase-1 connectivity proof for Issue #74: a plain JDK program (the same
 * HttpClient stack the SSM side can use) calls the DeepEval evaluation
 * service over HTTP and verifies the structured result.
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
        HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5))
                .build();

        // 1) health
        HttpResponse<String> health = client.send(
                HttpRequest.newBuilder(URI.create(base + "/health")).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        System.out.println("GET /health -> HTTP " + health.statusCode());
        System.out.println(health.body());
        require(health.statusCode() == 200, "health status");
        require(health.body().contains("\"deepeval_version\":\"4.3.6\""),
                "health reports deepeval 4.3.6");

        // 2) evaluate the good fixture with deterministic metrics only,
        //    so the smoke needs no judge credentials.
        String payload = """
                {
                  "task_ref": "fixture-coding-fix-good",
                  "input": "修复登录接口在用户不存在时抛出的空指针异常，并补充单元测试覆盖该场景。",
                  "actual_output": "根因：登录服务未对按用户名查询的空结果判空即解引用。已在解引用前增加判空并返回明确的未注册提示；新增单元测试覆盖用户不存在场景，全部通过。",
                  "expected_output": "根因：登录服务未对按用户名查询的空结果判空即解引用。已在解引用前增加判空并返回明确的未注册提示；新增单元测试覆盖用户不存在场景，全部通过。",
                  "expected_patterns": [".*单元测试覆盖用户不存在场景.*", ".*全部通过.*"],
                  "tools_called": [{"name": "read_file"}, {"name": "apply_patch"}, {"name": "run_tests"}],
                  "expected_tools": [{"name": "read_file"}, {"name": "apply_patch"}, {"name": "run_tests"}],
                  "metrics": ["tool_correctness", "exact_match", "pattern_match"]
                }
                """;
        HttpResponse<String> eval = client.send(
                HttpRequest.newBuilder(URI.create(base + "/evaluate"))
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(payload))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        System.out.println("POST /evaluate -> HTTP " + eval.statusCode());
        System.out.println(eval.body());
        require(eval.statusCode() == 200, "evaluate status");
        require(eval.body().contains("\"status\":\"completed\""),
                "evaluation status completed");
        require(eval.body().contains("\"metric_key\":\"tool_correctness\""),
                "tool_correctness present");
        require(eval.body().contains("\"score\":1.0"),
                "deterministic scores are 1.0 for the good fixture");

        System.out.println("SMOKE PASSED: Java client reached the DeepEval service "
                + "and received structured, framework-produced results.");
    }

    private static void require(boolean condition, String label) {
        if (!condition) {
            System.out.println("SMOKE FAILED at: " + label);
            System.exit(1);
        }
    }
}
