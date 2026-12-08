import { isAbsolute } from "node:path";
import { readDispatchApprovals } from "./dispatch-approvals.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { originalLeaderAttachment } from "./original-leader-attachment.mjs";
import { originalLeaderDelivery, originalLeaderResult } from "./original-leader-delivery.mjs";
import { originalLeaderDeliveryLedger, originalLeaderDeliveryMigration } from "./original-leader-delivery-ledger.mjs";
import { runtimeOwnedByOtherBinding } from "./runtime-owner.js";

const route = "/api/chat/leader/attachments";
const maxBodyBytes = 32_768;

async function readMessage(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) return { status: 413 };
    chunks.push(chunk);
  }
  try {
    return { input: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) };
  } catch {
    return { status: 400 };
  }
}

export function createOriginalLeaderRoutes({
  owners, files, store, verifySession, uploadOrigin, leaderApprovals, excludedPorts, sessionToken
}) {
  if (typeof leaderApprovals !== "string" || !isAbsolute(leaderApprovals)) throw new TypeError("Invalid leader approvals path");
  const approvals = readDispatchApprovals(leaderApprovals);
  const bySpace = new Map(approvals.map(entry => [entry.spaceId, { ...entry, role: "leader" }]));
  if (bySpace.size !== approvals.length ||
      approvals.some(entry => excludedPorts.includes(entry.port) || entry.token === sessionToken)) {
    throw new Error("Original leader bridges require independent approval");
  }

  const findLeader = owners.prepare(`
    SELECT m.id AS memberId, b.generation, b.binding_key AS bindingKey
    FROM team_members m JOIN vika_bindings b ON b.member_id = m.id
    WHERE m.space_id = ? AND m.role = 'leader' AND b.state = 'pending_verification'
  `);
  const runtimeConflict = runtimeOwnedByOtherBinding(owners);
  function bridgeForLeader({ spaceId, memberId, generation, bindingKey }) {
    const bridge = bySpace.get(spaceId);
    if (bridge?.memberId !== memberId || bridge.generation !== generation ||
        bridge.bindingKey !== bindingKey || runtimeConflict(spaceId, memberId, generation, bridge.expectedBinding)) return null;
    return bridge;
  }

  files.exec(originalLeaderDeliveryMigration);
  const ledger = originalLeaderDeliveryLedger(files);
  const service = originalLeaderAttachment({
    store: { leaderBindingForSpace: id => findLeader.get(id) },
    uploads: store,
    targetForPrincipal(principal) {
      const bridge = bySpace.get(principal.spaceId);
      if (!bridge || !bridgeForLeader(bridge)) return null;
      const { spaceId, memberId, generation, bindingKey } = bridge;
      return { accountId: principal.accountId, spaceId, memberId, generation, bindingKey };
    },
    deliver: originalLeaderDelivery({ ledger, bridgeForLeader }),
    lookup: originalLeaderResult({ ledger, bridgeForLeader })
  });

  return async (request, reply) => {
    const { method, url } = request;
    const requestId = method === "GET" && url.startsWith(route + "/") ? url.slice(route.length + 1) : null;
    if (url !== route && !validDispatchRequestId(requestId)) return false;

    const respond = (status, data) => {
      reply(status, data);
      return true;
    };
    if (method !== "GET" && method !== "POST") return respond(405, { error: "method-not-allowed" });
    if (method === "POST" && request.headers.origin !== uploadOrigin) {
      return respond(403, { error: "origin-rejected" });
    }
    const { cookie } = request.headers;
    const owner = await verifySession(cookie);
    if (!owner) return respond(401, { error: "sign-in-required" });
    if (method === "GET" && !requestId) return respond(200, { available: service.available(owner) });
    const sameOwner = async () => {
      const current = await verifySession(cookie);
      return current?.accountId === owner.accountId && current.spaceId === owner.spaceId;
    };

    let result;
    if (method === "POST") {
      if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
        return respond(415, { error: "json-required" });
      }
      if (Number(request.headers["content-length"]) > maxBodyBytes) {
        return respond(413, { error: "request-too-large" });
      }
      const { input, status } = await readMessage(request);
      if (status) return respond(status, { error: status === 413 ? "request-too-large" : "invalid-message" });
      if (!await sameOwner()) return respond(401, { error: "sign-in-required" });
      result = await service.submit(owner, input);
    } else {
      result = await service.status(owner, requestId);
    }
    if (!await sameOwner()) return respond(401, { error: "sign-in-required" });
    return respond(result.status, result.data ?? { error: result.code });
  };
}
