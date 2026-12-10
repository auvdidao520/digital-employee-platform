import { requestLoopbackJson } from "./loopback-json.js";
import { positiveSafeInteger } from "./vika-identifiers.js";

export function legacyCookie(header) {
  if (typeof header !== "string" || header.length > 8192) return null;
  const tokens = [];
  for (const raw of header.split(";")) {
    const part = raw.trim();
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== "JSESSIONID") continue;
    if (part.slice(0, separator) !== "JSESSIONID") return null;
    tokens.push(part.slice(separator + 1));
  }
  return tokens.length === 1 && /^[A-Za-z0-9_.-]{16,128}$/.test(tokens[0])
    ? "JSESSIONID=" + tokens[0] : null;
}

function validatePairs(pairs) {
  if (!Array.isArray(pairs)) throw new TypeError("Original-session account pairs must be an array");
  const bySubject = new Map(), accounts = new Set(), spaces = new Set();
  for (const pair of pairs) {
    const { legacySubject, accountId, spaceId } = pair ?? {};
    if (!positiveSafeInteger(legacySubject) || !positiveSafeInteger(accountId) || !positiveSafeInteger(spaceId) ||
        bySubject.has(legacySubject) || accounts.has(accountId) || spaces.has(spaceId)) {
      throw new TypeError("Original-session account pairs must be valid and one-to-one");
    }
    bySubject.set(legacySubject, { accountId, spaceId });
    accounts.add(accountId);
    spaces.add(spaceId);
  }
  return bySubject;
}

// Configuration only: neither realm IDs nor the Java destination come from browser input.
// Invoke again for a later operation; never cache the legacy session's validity.
export function createOriginalAppSessionVerifier({ javaPort, contextPath = "", token, pairs, readCurrentOwner }) {
  if (!Number.isInteger(javaPort) || javaPort < 1 || javaPort > 65535 ||
      typeof contextPath !== "string" || !/^(?:\/[A-Za-z0-9_-]+)*(?![\s\S])/.test(contextPath) ||
      typeof token !== "string" || token.length !== 43 || !/^[A-Za-z0-9_-]+$/.test(token) ||
      typeof readCurrentOwner !== "function") throw new TypeError("Invalid original-session service configuration");
  const bySubject = validatePairs(pairs);
  const path = contextPath + "/api/internal/original-app/session";
  return async cookieHeader => {
    const cookie = legacyCookie(cookieHeader);
    if (!cookie || !bySubject.size) return null;
    const result = await requestLoopbackJson(javaPort, path, {
      Accept: "application/json", Authorization: "Bearer " + token, Cookie: cookie
    }, { timeoutMs: 1500, maxBytes: 1024 });
    const data = result.value?.data;
    if (result.status !== 200 || result.value?.code !== 0 || !data ||
        Object.keys(data).length !== 1 || !Object.hasOwn(data, "subject") ||
        !positiveSafeInteger(data.subject)) return null;
    const enrollment = bySubject.get(data.subject);
    if (!enrollment) return null;
    try {
      const current = await readCurrentOwner(enrollment.accountId);
      return current?.accountId === enrollment.accountId && current.spaceId === enrollment.spaceId
        ? { ...enrollment } : null;
    } catch {
      return null;
    }
  };
}
