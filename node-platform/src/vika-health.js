import { Agent, get } from "node:http";

const bindingPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tokenPattern = /^[\x21-\x7e]{32,512}$/;
const maxReplyBytes = 4096;

// A response proves only that the configured local bridge answered with
// the provisioned marker. It does not grant activation or prove OV isolation.
export async function probeVikaBridge({ port, token, expectedBinding }, { timeoutMs = 2500 } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== "string" || !tokenPattern.test(token) ||
      typeof expectedBinding !== "string" || !bindingPattern.test(expectedBinding)) {
    throw new TypeError("无效的本机 Vika 桥接配置");
  }

  // Do not inherit the process-wide agent or its environment proxy.
  const agent = new Agent({ keepAlive: false });
  try {
    const response = await new Promise((resolve, reject) => {
      const request = get({
        hostname: "127.0.0.1", port, path: "/health", agent,
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(timeoutMs)
      }, resolve);
      request.once("error", reject);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      if (response.statusCode === 401 || response.statusCode === 403) return "authorization-failed";
      if (response.statusCode === 503) return "not-ready";
      return "unavailable";
    }

    const chunks = [];
    let bytes = 0;
    for await (const chunk of response) {
      bytes += chunk.length;
      if (bytes > maxReplyBytes) return "unavailable";
      chunks.push(chunk);
    }
    const health = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (typeof health?.ready !== "boolean") return "unavailable";
    if (!health.ready) return "not-ready";
    if (typeof health.binding !== "string" || !bindingPattern.test(health.binding)) return "unavailable";
    return health.binding === expectedBinding ? "bridge-confirmed" : "binding-mismatch";
  } catch {
    return "unavailable";
  } finally {
    agent.destroy();
  }
}
