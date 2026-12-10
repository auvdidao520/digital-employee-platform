import { createHash } from "node:crypto";
import { requestLoopbackJson } from "./loopback-json.js";
import { readPrivateJsonFile } from "./private-json.js";
import { positiveSafeInteger } from "./vika-identifiers.js";

const root = "digital-employee";
const userPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}(?![\s\S])/;
const filePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,89}\.(?:md|txt)(?![\s\S])/;
const validApiKey = value => typeof value === "string" && /^[\x21-\x7e]{24,512}(?![\s\S])/.test(value);
export const validKnowledgeFile = value => typeof value === "string" && filePattern.test(value);

export function knowledgeSearchText(params) {
  const tokens = params.getAll("q");
  if (tokens.length > 1) return null;
  const query = tokens[0]?.trim() ?? "";
  return [...query].length > 160 || /[\p{Cc}]/u.test(query) ? null : query;
}

export function knowledgeHref(query = "", name = "") {
  const params = new URLSearchParams();
  if (name) params.set("file", name);
  if (query) params.set("q", query);
  return (name ? "/knowledge/detail" : "/knowledge") + (params.size ? "?" + params : "");
}

export function readKnowledgeAccess(filename) {
  if (!filename) return null;
  try {
    const config = readPrivateJsonFile(filename);
    if (!config || Object.keys(config).length !== 2 || !Number.isInteger(config.port) ||
        config.port <= 0 || config.port > 65535 || !Array.isArray(config.spaces)) throw Error();
    for (const row of config.spaces) {
      if (!row || Object.keys(row).some(key => !["spaceId", "account", "user", "apiKey", "allowImport"].includes(key)) ||
          (row.allowImport !== undefined && typeof row.allowImport !== "boolean") || !positiveSafeInteger(row.spaceId) ||
          typeof row.account !== "string" || !userPattern.test(row.account) ||
          typeof row.user !== "string" || !userPattern.test(row.user) || !validApiKey(row.apiKey)) throw Error();
    }
    for (const key of [row => row.spaceId, row => (row.account + "/" + row.user).toLowerCase(), row => row.apiKey]) {
      if (new Set(config.spaces.map(key)).size !== config.spaces.length) throw Error();
    }
    return config;
  } catch {
    throw new Error("知识库授权配置无效：须使用仅宿主可读的配置和独立用户密钥");
  }
}

function endpoint(path, uri) {
  return path + "?" + new URLSearchParams({ uri });
}

function privateRoot(user) {
  return "viking://user/" + user + "/resources/" + root;
}

function projectFiles(prefix, rows) {
  const selected = new Map();
  for (const item of rows) {
    if (typeof item?.uri !== "string" || !item.uri.startsWith(prefix + "/")) continue;
    const name = item.uri.slice(prefix.length + 1);
    if (validKnowledgeFile(name) && !selected.has(name)) {
      const summary = typeof item.abstract === "string" ? [...item.abstract.trim()].slice(0, 280).join("") : "";
      selected.set(name, { name, summary });
    }
    // 不在此截断：未发布导入会占满名额把已发布资料藏掉（Issue #363）；
    // 发布判定在 published-knowledge.js，展示上限在过滤后施加。响应体本身有 256KB 上限兜底。
  }
  return [...selected.values()];
}

export function createPrivateKnowledge(access) {
  const spaces = new Map(access?.spaces.map(row => [row.spaceId, row]));
  function call(path, apiKey, body, timeoutMs = 3500) {
    return requestLoopbackJson(access.port, path, apiKey ? { "X-API-Key": apiKey } : {}, {
      timeoutMs, maxBytes: 256 * 1024, body: body === undefined ? undefined : JSON.stringify(body)
    });
  }

  async function scoped(spaceId, operation) {
    const row = spaces.get(spaceId);
    if (!row) return { state: "disabled" };
    const prefix = privateRoot(row.user);
    // Require proof of the exact ordinary identity before making tenant data requests.
    const probe = await call("/health", row.apiKey);
    const identity = probe.value;
    if (probe.status !== 200 || identity?.status !== "ok" || identity.healthy !== true ||
        identity.auth_mode !== "api_key" || identity.role !== "user" ||
        identity.account_id !== row.account || identity.user_id !== row.user) return { state: "unavailable" };
    return operation(prefix, row.apiKey);
  }

  function bindingForSpace(spaceId) {
    const row = spaces.get(spaceId);
    if (!row) return null;
    const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const scope = hash([access.port, row.account, row.user]);
    return { scope, target: hash([scope, row.apiKey]) };
  }
  return {
    bindingForSpace,
    mayImport: spaceId => spaces.get(spaceId)?.allowImport === true,
    write(spaceId, name, body, expectedTarget) {
      if (!spaces.get(spaceId)?.allowImport || !validKnowledgeFile(name) || bindingForSpace(spaceId)?.target !== expectedTarget) {
        return Promise.resolve({ state: "denied" });
      }
      return scoped(spaceId, async (prefix, key) => {
        const uri = prefix + "/" + name;
        const result = await call("/api/v1/content/write", key, { uri, content: body, mode: "replace", wait: true }, 12_000);
        if (result.status === undefined) return { state: "uncertain" };
        const receipt = result.value?.result;
        return { state: result.status === 200 && result.value?.status === "ok" && receipt?.uri === uri &&
          receipt.content_updated === true && receipt.vector_status === "complete" ? "indexed" : "unavailable" };
      });
    },
    list(spaceId, query) {
      return scoped(spaceId, async (prefix, key) => {
        const response = query ? await call("/api/v1/search/find", key, { query, target_uri: prefix, limit: 40 }) :
          await call(endpoint("/api/v1/fs/ls", prefix), key);
        if (response.status === 404) return { state: "ready", files: [] };
        const result = response.value?.result;
        const rows = query ? result?.resources : result;
        if (response.status !== 200 || response.value?.status !== "ok" || !Array.isArray(rows)) {
          return { state: "unavailable" };
        }
        return { state: "ready", files: projectFiles(prefix, rows) };
      });
    },
    read(spaceId, name) {
      if (!validKnowledgeFile(name)) return { state: "missing" };
      return scoped(spaceId, async (prefix, key) => {
        const response = await call(endpoint("/api/v1/content/read", prefix + "/" + name), key);
        if (response.status === 403 || response.status === 404) return { state: "missing" };
        const body = response.value?.result;
        if (response.status !== 200 || response.value?.status !== "ok" || typeof body !== "string" ||
            Buffer.byteLength(body) > 64 * 1024) return { state: "unavailable" };
        return { state: "ready", body };
      });
    }
  };
}
