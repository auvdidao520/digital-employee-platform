import { runtimeOwnedByOtherBinding } from "./runtime-owner.js";
import { randomUUID } from "node:crypto";
import { canceledUnsentScheduleLookup, currentScheduleLeaseLookup } from "./daily-schedules.js";
import { dispatchPauseLookup } from "./member-dispatch-control.js";
import { dispatchAnchor, insertDispatchAnchorStatement } from "./dispatch-anchors.js";
import { serializeVikaOrder } from "./vika-submit-order.js";
import { positiveSafeInteger } from "./vika-identifiers.js";

export const dispatchMigration = `
  DROP INDEX team_members_space;
  CREATE UNIQUE INDEX team_members_space ON team_members (space_id, id);
  CREATE TABLE dispatch_intents (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    binding_generation INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    attempt_nonce TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    instruction TEXT NOT NULL,
    UNIQUE (space_id, request_id),
    FOREIGN KEY (space_id, member_id) REFERENCES team_members(space_id, id),
    FOREIGN KEY (member_id, binding_generation) REFERENCES vika_bindings(member_id, generation)
  ) STRICT;
  CREATE INDEX dispatch_intents_binding ON dispatch_intents (member_id, binding_generation);
`;

export const dispatchDestinationMigration = `
  CREATE TABLE dispatch_destinations (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_intents(id),
    bridge_port INTEGER NOT NULL CHECK (bridge_port BETWEEN 1 AND 65535),
    bridge_binding TEXT NOT NULL
  ) STRICT;
`;

export const dispatchAttachmentMigration = `
  CREATE TABLE dispatch_attachments (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_intents(id),
    name TEXT NOT NULL,
    content TEXT NOT NULL CHECK(length(content) BETWEEN 4 AND 5464)
  ) STRICT;
`;

const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/;
export const validDispatchRequestId = value => typeof value === "string" && requestIdPattern.test(value);
const isText = (value, max) => typeof value === "string" && value.length <= max && value.trim().length > 0;

function toIntent(row) {
  if (!row) return null;
  const { nonce, ...fields } = row;
  return { ...fields, attemptKey: row.id + "-" + nonce };
}

// Reserve in SQLite before making any bridge request.
export function dispatchIntentStore(db, transaction) {
  const columns = `id, space_id AS spaceId, member_id AS memberId, binding_generation AS bindingGeneration,
    request_id AS requestId, attempt_nonce AS nonce, title, instruction`;
  const byRequest = db.prepare(`SELECT ${columns} FROM dispatch_intents WHERE space_id = ? AND request_id = ?`);
  const byId = db.prepare(`SELECT ${columns} FROM dispatch_intents WHERE space_id = ? AND id = ?`);
  const nextId = db.prepare("SELECT COALESCE(MAX(id), 0) + 1 AS id FROM dispatch_intents");
  const insert = db.prepare(`
    INSERT INTO dispatch_intents (id, space_id, member_id, binding_generation, request_id, attempt_nonce, title, instruction, created_at)
    SELECT ?, m.space_id, m.id, b.generation, ?, ?, ?, ?, ?
    FROM team_members m JOIN vika_bindings b ON b.member_id = m.id
    WHERE m.space_id = ? AND m.id = ? AND m.role = 'employee' AND b.state = 'pending_verification'
    RETURNING ${columns}
  `);
  const bindings = db.prepare(`
    SELECT m.id AS memberId, m.name, b.generation, b.binding_key AS bindingKey
    FROM team_members m JOIN vika_bindings b ON b.member_id = m.id
    WHERE m.space_id = ? AND m.role = ? AND b.state = 'pending_verification'
    ORDER BY m.id
  `);
  const paused=dispatchPauseLookup(db);
  const runtimeConflict=runtimeOwnedByOtherBinding(db);
  const canceledSchedule=canceledUnsentScheduleLookup(db);
  const currentScheduleLease=currentScheduleLeaseLookup(db);
  const destination = db.prepare(`
    SELECT d.bridge_port AS port, d.bridge_binding AS binding, a.bridge_binding AS accepted
    FROM dispatch_destinations d LEFT JOIN dispatch_acceptances a ON a.intent_id = d.intent_id
    WHERE d.intent_id = ?
  `);
  const insertAnchor = insertDispatchAnchorStatement(db);
  const reservedByAnchor = db.prepare(`
    SELECT i.id, m.name AS assignee, a.intent_id IS NOT NULL AS accepted,
      paused.member_id IS NOT NULL AS dispatchPaused
    FROM dispatch_public_anchors k JOIN dispatch_destinations p ON p.intent_id = k.intent_id
    JOIN dispatch_intents i ON i.id = p.intent_id
    JOIN team_members m ON m.space_id = i.space_id AND m.id = i.member_id
    LEFT JOIN dispatch_acceptances a ON a.intent_id = p.intent_id
    LEFT JOIN member_dispatch_pauses paused ON paused.space_id=i.space_id AND paused.member_id=i.member_id
      AND paused.generation=i.binding_generation
    WHERE i.space_id = ? AND k.anchor = ?
  `);
  const attachmentFor = db.prepare("SELECT name, content FROM dispatch_attachments WHERE intent_id = ?");
  const putAttachment = db.prepare("INSERT INTO dispatch_attachments VALUES (?, ?, ?)");
  const pinDestination = db.prepare("INSERT INTO dispatch_destinations VALUES (?, ?, ?)");
  // The board gets only display fields, never the instruction or delivery identifiers.
  const draftsForSpace = db.prepare(`
    SELECT d.title, m.name AS assignee
    FROM dispatch_intents d JOIN team_members m ON m.space_id = d.space_id AND m.id = d.member_id
    WHERE d.space_id = ?
      AND NOT EXISTS (SELECT 1 FROM dispatch_acceptances a WHERE a.intent_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM dispatch_destinations p WHERE p.intent_id = d.id)
    ORDER BY d.id DESC
    LIMIT 50
  `);
  return {
    dispatchBindingsForSpace: spaceId => bindings.all(spaceId, "employee"),
    isDispatchPaused:paused,
    dispatchRuntimeConflict:runtimeConflict,
    leaderBindingForSpace: spaceId => bindings.get(spaceId, "leader") ?? null,
    reservedDispatchForAnchor(spaceId, anchor) {
      const record = reservedByAnchor.get(spaceId, anchor);
      return record ? { ...toIntent(byId.get(spaceId, record.id)), assignee: record.assignee,
        accepted: record.accepted, dispatchPaused:Boolean(record.dispatchPaused), attachment: attachmentFor.get(record.id) || null } : null;
    },
    dispatchReportDestination(spaceId, intentId) {
      if (!byId.get(spaceId, intentId)) return null;
      const pinned = destination.get(intentId);
      return pinned?.accepted === pinned?.binding && pinned?.accepted
        ? { port: pinned.port, bridgeBinding: pinned.binding } : null;
    },
    dispatchDraftsForSpace(spaceId) {
      if (!positiveSafeInteger(spaceId)) return [];
      return draftsForSpace.all(spaceId);
    },
    recordDispatchIntent(spaceId, { memberId, requestId, title, instruction, attachment = null }, approval = null, scheduleLease = null) {
      if (!positiveSafeInteger(spaceId) || !positiveSafeInteger(memberId) ||
          !validDispatchRequestId(requestId) ||
          !isText(title, 200) || !isText(instruction, 6000)) throw new TypeError("无效的派工草稿");
      return transaction(() => {
        if (scheduleLease && !currentScheduleLease(spaceId,requestId,approval,scheduleLease)) return {state:"lease-stale"};
        if (approval && (approval.spaceId !== spaceId || approval.memberId !== memberId ||
            !bindings.all(spaceId, "employee").some(row => row.memberId === memberId &&
              row.generation === approval.generation && row.bindingKey === approval.bindingKey) ||
            paused(spaceId,memberId,approval.generation) ||
            runtimeConflict(spaceId,memberId,approval.generation,approval.expectedBinding))) {
          return { state: "target-unavailable" };
        }
        const previous = byRequest.get(spaceId, requestId);
        if (previous) {
          if (previous.memberId !== memberId || previous.title !== title || previous.instruction !== instruction) {
            return { state: "request-conflict" };
          }
          if (approval) {
            const stored = attachmentFor.get(previous.id);
            if (stored?.name !== attachment?.name || stored?.content !== attachment?.content) {
              return { state: "request-conflict" };
            }
            const pinned = destination.get(previous.id);
            if (previous.bindingGeneration !== approval.generation || pinned?.port !== approval.port ||
                pinned.binding !== approval.expectedBinding || (pinned.accepted && pinned.accepted !== pinned.binding)) {
              return { state: "request-conflict" };
            }
            return { state: "already-recorded", intent: toIntent(previous), accepted: Boolean(pinned.accepted) };
          }
          return { state: "already-recorded", intent: toIntent(previous) };
        }
        if (approval && canceledSchedule(spaceId,requestId)) return {state:"target-unavailable"};
        // Calculate the exact key under the write lock before reserving any row.
        const { id } = nextId.get();
        const nonce = randomUUID();
        if (approval && serializeVikaOrder({ key: id + "-" + nonce, title, text: instruction, attachment }) === null) {
          return { state: "invalid-order" };
        }
        const row = insert.get(id, requestId, nonce, title, instruction, Date.now(), spaceId, memberId);
        if (!row) return { state: "target-unavailable" };
        insertAnchor.run(row.id, dispatchAnchor(nonce));
        if (approval) pinDestination.run(row.id, approval.port, approval.expectedBinding);
        if (approval && attachment) putAttachment.run(row.id, attachment.name, attachment.content);
        return { state: "recorded", intent: toIntent(row) };
      });
    },
    dispatchIntentForSpace(spaceId, id) {
      if (!positiveSafeInteger(spaceId) || !positiveSafeInteger(id)) return null;
      return toIntent(byId.get(spaceId, id));
    }
  };
}
