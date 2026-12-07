import { tokenDigest } from "./auth.js";
import { readPrivateJsonFile } from "./private-json.js";
import { positiveSafeInteger, validBindingKey } from "./vika-identifiers.js";
import { validKnowledgeFile } from "./private-knowledge.js";

const credentialPattern = /^[A-Za-z0-9._~-]{32,256}(?![\s\S])/;
const identityFields = ["spaceId","memberId","generation","bindingKey","role","token"];

export function readMemberKnowledgeAccess(filename) {
  if (!filename) return [];
  try {
    const rows = readPrivateJsonFile(filename);
    if (!Array.isArray(rows) || rows.some(row =>
      !row || Object.keys(row).length !== identityFields.length || !identityFields.every(key=>Object.hasOwn(row,key)) ||
      ![row.spaceId,row.memberId,row.generation].every(positiveSafeInteger) ||
      !validBindingKey(row.bindingKey) || !["employee","leader"].includes(row.role) ||
      typeof row.token !== "string" || !credentialPattern.test(row.token))) throw Error();
    if (new Set(rows.map(row=>row.memberId)).size !== rows.length ||
        new Set(rows.map(row=>row.token)).size !== rows.length) throw Error();
    return rows;
  } catch { throw new Error("员工知识库凭据必须单独分配给当前实例"); }
}

function activeBinding(store, grant) {
  const binding = grant.role === "leader" ? store.leaderBindingForSpace(grant.spaceId) :
    store.dispatchBindingsForSpace(grant.spaceId).find(row=>row.memberId === grant.memberId);
  return binding?.memberId === grant.memberId && binding.generation === grant.generation &&
    binding.bindingKey === grant.bindingKey;
}

export function createMemberKnowledge(store, knowledge, published, config, reservedTokens = []) {
  const reserved = new Set(reservedTokens);
  if (config.some(row=>reserved.has(row.token))) throw new Error("知识库成员凭据不得复用其他服务的授权");
  const byToken = new Map(config.map(({token,...row})=>[tokenDigest(token),row]));
  const byMember = new Map(config.map(({token,...row})=>[row.memberId,row]));
  function grantForSpace(spaceId,memberId) {
    const grant = byMember.get(memberId);
    return grant?.spaceId === spaceId && activeBinding(store,grant) ? grant : null;
  }
  function authorized(grant) {
    if (!grant || !activeBinding(store,grant)) return null;
    const target = knowledge.bindingForSpace(grant.spaceId);
    return target ? store.memberKnowledgeGrantIdentity(grant,target.scope) : null;
  }
  async function scoped(auth, read) {
    const token = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const grant = credentialPattern.test(token) ? byToken.get(tokenDigest(token)) : null;
    if (!grant) return {status:401};
    const permission=authorized(grant);
    if (!permission) return {status:403};
    const result = await read(grant.spaceId);
    return authorized(grant)===permission ? {status:200,result} : {status:403};
  }
  return {
    activeForOwner(spaceId) {
      if (!config.some(row=>row.spaceId===spaceId) || !knowledge.bindingForSpace(spaceId)) return [];
      return store.membersForSpace(spaceId).flatMap(({id,name,role})=>{
        const grant=grantForSpace(spaceId,id);
        return grant ? [{id,name,role,granted:Boolean(authorized(grant))}] : [];
      });
    },
    setByOwner(principal, memberId, allowed, now) {
      const grant = grantForSpace(principal.spaceId,memberId);
      const target = knowledge.bindingForSpace(principal.spaceId);
      return Boolean(grant && target && store.setMemberKnowledgeGrant(principal,grant,target.scope,allowed,now));
    },
    list(auth,query) {
      return scoped(auth,spaceId=>published.list(spaceId,query));
    },
    read(auth,file) {
      if (!validKnowledgeFile(file)) return Promise.resolve({status:400});
      return scoped(auth,spaceId=>published.read(spaceId,file));
    }
  };
}
