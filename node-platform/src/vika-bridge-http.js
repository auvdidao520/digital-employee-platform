import { Agent, get } from "node:http";

import { validBridgeBinding } from "./vika-identifiers.js";

const tokenPattern = /^[\x21-\x7e]{32,512}(?![\s\S])/;

export function validateVikaBridgeConfig({ port, token, expectedBinding }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== "string" || !tokenPattern.test(token) ||
      !validBridgeBinding(expectedBinding) || expectedBinding.length !== 36) {
    throw new TypeError("无效的本机 Vika 桥接配置");
  }
}

// Keep authorization on this loopback hop: no global proxy and no redirects.
export async function readVikaBridgeJson({ port, token }, path, { timeoutMs, maxBytes, expectedBinding }) {
  const agent = new Agent({ keepAlive: false });
  const headers = { Authorization: "Bearer " + token };
  if (expectedBinding !== undefined) headers["x-dep-binding"] = expectedBinding;
  try {
    const response = await new Promise((resolve, reject) => {
      const req = get({ hostname: "127.0.0.1", port, path, agent, headers,
        signal: AbortSignal.timeout(timeoutMs) }, resolve);
      req.once("error", reject);
    });
    if (response.statusCode !== 200) {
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
    return { status: 200, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) };
  } catch {
    return {};
  } finally {
    agent.destroy();
  }
}
