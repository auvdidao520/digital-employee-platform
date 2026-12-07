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

  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) return "authorization-failed";
      if (response.status === 503) return "not-ready";
      return "unavailable";
    }

    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxReplyBytes) {
        await reader.cancel();
        return "unavailable";
      }
      chunks.push(value);
    }
    const health = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (health?.ready !== true) return "not-ready";
    if (typeof health.binding !== "string" || !bindingPattern.test(health.binding)) return "unavailable";
    return health.binding === expectedBinding ? "bridge-confirmed" : "binding-mismatch";
  } catch {
    return "unavailable";
  }
}
