import { requestLoopbackJson } from "./loopback-json.js";

import { validBridgeBinding } from "./vika-identifiers.js";

const tokenPattern = /^[\x21-\x7e]{32,512}(?![\s\S])/;

export function validateVikaBridgeConfig({ port, token, expectedBinding }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== "string" || !tokenPattern.test(token) ||
      !validBridgeBinding(expectedBinding) || expectedBinding.length !== 36) {
    throw new TypeError("无效的本机 Vika 桥接配置");
  }
}

export function requestVikaBridgeJson({ port, token }, path, options) {
  const { expectedBinding, ...limits } = options;
  const headers = { Authorization: "Bearer " + token };
  if (expectedBinding !== undefined) headers["x-dep-binding"] = expectedBinding;
  return requestLoopbackJson(port, path, headers, limits);
}
