import { Agent, request } from "node:http";

// Use explicit TCP loopback. Neither redirects nor environment proxies carry credentials elsewhere.
export async function requestLoopbackJson(port, path, headers, { timeoutMs, maxBytes, body, successStatus = 200 }) {
  const agent = new Agent({ keepAlive: false });
  headers = { ...headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["Content-Length"] = Buffer.byteLength(body);
  }
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path, agent, headers, method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(timeoutMs) }, resolve);
      req.once("error", reject);
      req.end(body);
    });
    if (response.statusCode !== successStatus) {
      response.destroy();
      return { status: response.statusCode };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maxBytes) return {};
      chunks.push(chunk);
    }
    return { status: successStatus, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) };
  } catch {
    return {};
  } finally {
    agent.destroy();
  }
}
