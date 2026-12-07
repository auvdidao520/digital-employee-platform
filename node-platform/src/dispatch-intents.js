import { randomUUID } from "node:crypto";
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

const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/;
const isText = (value, max) => typeof value === "string" && value.length <= max && value.trim().length > 0;

function toIntent(row) {
  if (!row) return null;
  const { nonce, ...fields } = row;
  return { ...fields, attemptKey: row.id + "-" + nonce };
}

// Records local intent only. No active binding or network action is created here.
export function dispatchIntentStore(db, transaction) {
  const columns = `id, space_id AS spaceId, member_id AS memberId, binding_generation AS bindingGeneration,
    request_id AS requestId, attempt_nonce AS nonce, title, instruction`;
  const byRequest = db.prepare(`SELECT ${columns} FROM dispatch_intents WHERE space_id = ? AND request_id = ?`);
  const byId = db.prepare(`SELECT ${columns} FROM dispatch_intents WHERE space_id = ? AND id = ?`);
  const insert = db.prepare(`
    INSERT INTO dispatch_intents (space_id, member_id, binding_generation, request_id, attempt_nonce, title, instruction)
    SELECT m.space_id, m.id, b.generation, ?, ?, ?, ?
    FROM team_members m JOIN vika_bindings b ON b.member_id = m.id
    WHERE m.space_id = ? AND m.id = ? AND m.role = 'employee' AND b.state = 'pending_verification'
    RETURNING ${columns}
  `);
  // The board gets only display fields, never the instruction or delivery identifiers.
  const draftsForSpace = db.prepare(`
    SELECT d.title, m.name AS assignee
    FROM dispatch_intents d JOIN team_members m ON m.space_id = d.space_id AND m.id = d.member_id
    WHERE d.space_id = ?
      AND NOT EXISTS (SELECT 1 FROM dispatch_acceptances a WHERE a.intent_id = d.id)
    ORDER BY d.id DESC
    LIMIT 50
  `);
  return {
    dispatchDraftsForSpace(spaceId) {
      if (!positiveSafeInteger(spaceId)) return [];
      return draftsForSpace.all(spaceId);
    },
    recordDispatchIntent(spaceId, { memberId, requestId, title, instruction }) {
      if (!positiveSafeInteger(spaceId) || !positiveSafeInteger(memberId) ||
          typeof requestId !== "string" || !requestIdPattern.test(requestId) ||
          !isText(title, 200) || !isText(instruction, 6000)) throw new TypeError("无效的派工草稿");
      return transaction(() => {
        const previous = byRequest.get(spaceId, requestId);
        if (previous) {
          if (previous.memberId !== memberId || previous.title !== title || previous.instruction !== instruction) {
            return { state: "request-conflict" };
          }
          return { state: "already-recorded", intent: toIntent(previous) };
        }
        const row = insert.get(requestId, randomUUID(), title, instruction, spaceId, memberId);
        return row ? { state: "recorded", intent: toIntent(row) } : { state: "target-unavailable" };
      });
    },
    dispatchIntentForSpace(spaceId, id) {
      if (!positiveSafeInteger(spaceId) || !positiveSafeInteger(id)) return null;
      return toIntent(byId.get(spaceId, id));
    }
  };
}
