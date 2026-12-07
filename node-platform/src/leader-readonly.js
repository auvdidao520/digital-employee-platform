import { tokenDigest } from "./auth.js";
import { readPrivateJsonFile } from "./private-json.js";
import { positiveSafeInteger, validBindingKey } from "./vika-identifiers.js";

const bearer = /^[A-Za-z0-9._~-]{32,256}(?![\s\S])/;

export function readLeaderAccess(filename) {
  if (!filename) return [];
  try {
    const rows = readPrivateJsonFile(filename);
    if (!Array.isArray(rows)) throw Error();
    const fields = ["spaceId", "memberId", "generation", "bindingKey", "token"];
    for (const row of rows) {
      if (!row || Object.keys(row).length !== fields.length || !fields.every(field => Object.hasOwn(row, field)) ||
          ![row.spaceId,row.memberId,row.generation].every(positiveSafeInteger) ||
          !validBindingKey(row.bindingKey) || typeof row.token !== "string" || !bearer.test(row.token)) throw Error();
    }
    for (const key of [row => row.spaceId, row => row.memberId, row => row.token]) {
      if (new Set(rows.map(key)).size !== rows.length) throw Error();
    }
    return rows;
  } catch { throw new Error("领导工具授权需要独立凭据和有效的当前领导绑定"); }
}

export function leaderGrantMatches(store,grant) {
  if (!grant) return false;
  const current=store.leaderBindingForSpace(grant.spaceId);
  return Boolean(current && current.memberId===grant.memberId && current.generation===grant.generation &&
    current.bindingKey===grant.bindingKey);
}

export function createLeaderAuthorizer(store, grants, reservedTokens = []) {
  const usedByOtherServices = new Set(reservedTokens);
  if (grants.some(grant => usedByOtherServices.has(grant.token))) {
    throw new Error("领导工具必须使用单独令牌，不得复用员工桥接或知识库凭据");
  }
  const byToken = new Map(grants.map(({ token, ...binding }) => [tokenDigest(token), binding]));
  return function authorizedSpace(authorization) {
    const token = typeof authorization === "string" && authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const grant = bearer.test(token) ? byToken.get(tokenDigest(token)) : null;
    if (!grant) return { status:401 };
    if (!leaderGrantMatches(store,grant)) return { status:403 };
    return { status:200, spaceId:grant.spaceId };
  };
}

export function createLeaderReadOnly(store, listApprovedEmployees, grants, reservedTokens = []) {
  const authorizedSpace = createLeaderAuthorizer(store, grants, reservedTokens);
  return {
    summary(authorization) {
      const access = authorizedSpace(authorization);
      if (access.status !== 200) return access;
      const summary = store.leaderSummaryForSpace(access.spaceId);
      return summary ? { status:200, summary } : { status:403 };
    },
    list(authorization) {
      const access = authorizedSpace(authorization);
      if (access.status !== 200) return access;
      const approved = new Set(listApprovedEmployees(access.spaceId).map(row => row.memberId));
      const employees = store.membersForSpace(access.spaceId).filter(member => member.role === "employee")
        .map(member => ({ id: member.id, name: member.name, dispatchEligible: approved.has(member.id) }));
      return { status: 200, employees };
    }
  };
}
