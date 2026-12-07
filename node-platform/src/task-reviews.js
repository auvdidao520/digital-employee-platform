import { validDispatchAnchor } from "./dispatch-state.js";

export const taskReviewNoteLimit = 400;

export function taskReviewInput(decision, value) {
  if (typeof value !== "string" || (decision !== "accepted" && decision !== "returned")) return null;
  const reason = value.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
  if (!reason.isWellFormed() || reason.length > taskReviewNoteLimit || /[\p{Cc}]/u.test(reason.replaceAll("\n", "")) ||
      (decision === "returned" && !reason)) return null;
  return { decision, reason };
}

export const taskReviewMigration = `
  CREATE TABLE task_owner_reviews (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_results(intent_id),
    reviewer_id INTEGER NOT NULL REFERENCES accounts(id),
    decision TEXT NOT NULL CHECK (decision IN ('accepted','returned')),
    reason TEXT NOT NULL CHECK (decision <> 'returned' OR length(reason) > 0),
    reviewed_at INTEGER NOT NULL
  ) STRICT;
`;

export function taskReviewStore(db, transaction) {
  const read = db.prepare(`
    SELECT v.decision, v.reason, v.reviewed_at AS reviewedAt
    FROM dispatch_public_anchors k
    JOIN dispatch_intents i ON i.id=k.intent_id
    JOIN task_owner_reviews v ON v.intent_id=i.id
    WHERE k.anchor=? AND i.space_id=?
  `);
  const target = db.prepare(`
    SELECT i.id FROM dispatch_public_anchors k
    JOIN dispatch_results r ON r.intent_id=k.intent_id
    JOIN dispatch_intents i ON i.id=k.intent_id
    JOIN spaces s ON s.id=i.space_id AND s.owner_id=?
    WHERE k.anchor=? AND s.id=?
  `);
  const insert = db.prepare(`
    INSERT INTO task_owner_reviews VALUES (?,?,?,?,?)
    ON CONFLICT(intent_id) DO NOTHING RETURNING intent_id
  `);
  return {
    taskReviewForSpace: (spaceId, anchor) => read.get(anchor, spaceId) ?? null,
    reviewTask({ accountId, spaceId }, anchor, decision, reason, now) {
      const judgment = taskReviewInput(decision, reason);
      if (!validDispatchAnchor(anchor) || !judgment) return "invalid";
      return transaction(() => {
        const row = target.get(accountId, anchor, spaceId);
        if (!row) return "missing";
        if (insert.get(row.id, accountId, judgment.decision, judgment.reason, now)) return "recorded";
        const prior = read.get(anchor, spaceId);
        return prior.decision === judgment.decision && prior.reason === judgment.reason ? "unchanged" : "conflict";
      });
    }
  };
}
