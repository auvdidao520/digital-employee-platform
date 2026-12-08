import { validBridgeBinding } from "./vika-identifiers.js";
import { requestVikaBridgeJson, validateVikaBridgeConfig } from "./vika-bridge-http.js";

// A response proves only that the configured local bridge answered with
// the provisioned marker. It does not grant activation or prove OV isolation.
export async function probeVikaBridge(config, { timeoutMs = 2500 } = {}) {
  validateVikaBridgeConfig(config);
  const { status, value: health } = await requestVikaBridgeJson(config, "/health", { timeoutMs, maxBytes: 4096 });
  if (status === 401 || status === 403) return "authorization-failed";
  if (status === 503) return "not-ready";
  if (status !== 200 || typeof health?.ready !== "boolean") return "unavailable";
  if (!health.ready) return "not-ready";
  if (!validBridgeBinding(health.binding)) return "unavailable";
  return health.binding === config.expectedBinding ? "bridge-confirmed" : "binding-mismatch";
}
