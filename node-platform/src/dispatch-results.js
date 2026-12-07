import { createHmac } from "node:crypto";
import { dispatchState } from "./dispatch-state.js";
import { validBridgeBinding, validNativeTaskId, positiveSafeInteger } from "./vika-identifiers.js";

// Use a domain-separated digest instead of sharing the private attempt nonce.
export const dispatchAnchor = nonce => "dispatch-" +
  createHmac("sha256", nonce).update("dep:conversation-anchor:v1").digest("base64url");

export const dispatchResultMigration = `
  CREATE TABLE dispatch_acceptances (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_intents(id),
    bridge_binding TEXT NOT NULL
  ) STRICT;
  CREATE TABLE dispatch_results (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_acceptances(intent_id),
    task_id TEXT NOT NULL,
    round INTEGER NOT NULL CHECK (round > 0),
    report_id INTEGER NOT NULL CHECK (report_id > 0),
    summary TEXT NOT NULL,
    draft TEXT NOT NULL
  ) STRICT;
`;

function completeReport(report) {
  return report?.state === "result" && validNativeTaskId(report.taskId) &&
    positiveSafeInteger(report.round) && positiveSafeInteger(report.reportId) &&
    typeof report.summary === "string" && typeof report.draft === "string" &&
    Buffer.byteLength(report.summary) + Buffer.byteLength(report.draft) <= 512 * 1024 &&
    Boolean(report.summary.trim() || report.draft.trim());
}

// Internal evidence ledger. Call only after verifying the bridge response for
// the original attempt; a queued receipt or final report is not user delivery.
export function dispatchResultStore(db, transaction, findIntent) {
  const acceptance = db.prepare("SELECT bridge_binding AS bridgeBinding FROM dispatch_acceptances WHERE intent_id = ?");
  const pinnedBinding = db.prepare("SELECT bridge_binding AS bridgeBinding FROM dispatch_destinations WHERE intent_id = ?");
  const insertAcceptance = db.prepare("INSERT INTO dispatch_acceptances VALUES (?, ?)");
  const columns = "r.task_id AS taskId, r.round, r.report_id AS reportId, r.summary, r.draft";
  const read = db.prepare(`
    SELECT ${columns} FROM dispatch_results r JOIN dispatch_intents i ON i.id = r.intent_id
    WHERE i.space_id = ? AND i.id = ?
  `);
  const insertResult = db.prepare("INSERT INTO dispatch_results VALUES (?, ?, ?, ?, ?, ?)");
  const history = `SELECT i.id, i.attempt_nonce AS nonce, i.title, m.name AS assignee, f.name AS attachmentName,
        a.intent_id IS NOT NULL AS accepted, r.intent_id IS NOT NULL AS hasReport
      FROM dispatch_intents i
      JOIN team_members m ON m.space_id = i.space_id AND m.id = i.member_id
      LEFT JOIN dispatch_acceptances a ON a.intent_id = i.id
      LEFT JOIN dispatch_destinations p ON p.intent_id = i.id
      LEFT JOIN dispatch_results r ON r.intent_id = a.intent_id
      LEFT JOIN dispatch_attachments f ON f.intent_id = i.id
      WHERE i.space_id = ? AND (a.intent_id IS NOT NULL OR p.intent_id IS NOT NULL)`;
  const allHistory = db.prepare(history);
  const conversations = db.prepare(`
    WITH history AS (${history}), recent AS (
      SELECT * FROM history WHERE accepted ORDER BY id DESC LIMIT 50
    )
    SELECT nonce, title, assignee, attachmentName, accepted, hasReport FROM (
      SELECT * FROM history WHERE NOT accepted UNION ALL SELECT * FROM recent
    )
    ORDER BY accepted, id DESC
  `);

  function boundIntent(spaceId, { intentId, bindingGeneration, attemptKey }) {
    const intent = findIntent(spaceId, intentId);
    if (!intent || intent.bindingGeneration !== bindingGeneration || intent.attemptKey !== attemptKey) return null;
    return intent;
  }

  return {
    conversationsForSpace(spaceId) {
      // Always keep unresolved attempts visible, even when newer receipts fill the archive.
      return conversations.all(spaceId).map(({ nonce, ...record }) => ({ ...record, anchor: dispatchAnchor(nonce) }));
    },
    dispatchStatusesForSpace(spaceId, anchors) {
      const wanted = new Set(anchors);
      const statuses = Object.create(null);
      for (const { nonce, accepted, hasReport } of allHistory.iterate(spaceId)) {
        const anchor = dispatchAnchor(nonce);
        if (!wanted.delete(anchor)) continue;
        statuses[anchor] = dispatchState({ accepted, hasReport });
        if (wanted.size === 0) break;
      }
      return statuses;
    },
    taskEvidenceForAnchor(spaceId, anchor) {
      for (const { id, nonce, ...evidence } of allHistory.iterate(spaceId)) {
        if (dispatchAnchor(nonce) !== anchor) continue;
        const report = evidence.hasReport ? read.get(spaceId, id) : null;
        return { ...evidence, anchor, report: report ? { summary: report.summary, draft: report.draft } : null };
      }
      return null;
    },
    recordDispatchAcceptance(spaceId, attempt) {
      if (!validBridgeBinding(attempt?.bridgeBinding)) return "invalid-evidence";
      return transaction(() => {
        const intent = boundIntent(spaceId, attempt);
        if (!intent) return "attempt-unavailable";
        const pinned = pinnedBinding.get(intent.id);
        if (pinned && pinned.bridgeBinding !== attempt.bridgeBinding) return "evidence-conflict";
        const previous = acceptance.get(intent.id);
        if (previous) return previous.bridgeBinding === attempt.bridgeBinding ? "already-recorded" : "evidence-conflict";
        insertAcceptance.run(intent.id, attempt.bridgeBinding);
        return "recorded";
      });
    },
    recordDispatchResult(spaceId, attempt, report) {
      if (!validBridgeBinding(attempt?.bridgeBinding) || !completeReport(report)) return "invalid-evidence";
      return transaction(() => {
        const intent = boundIntent(spaceId, attempt);
        if (!intent) return "attempt-unavailable";
        const proof = acceptance.get(intent.id);
        if (!proof) return "not-accepted";
        if (proof.bridgeBinding !== attempt.bridgeBinding) return "evidence-conflict";
        const previous = read.get(spaceId, intent.id);
        if (previous) {
          const same = Object.keys(previous).every(key => previous[key] === report[key]);
          return same ? "already-recorded" : "evidence-conflict";
        }
        insertResult.run(intent.id, report.taskId, report.round, report.reportId, report.summary, report.draft);
        return "recorded";
      });
    },
    // Internal callers use the attempt ID; browsers only use authorized public anchors.
    dispatchResultForSpace(spaceId, intentId) {
      if (!positiveSafeInteger(spaceId) || !positiveSafeInteger(intentId)) return null;
      return read.get(spaceId, intentId) ?? null;
    }
  };
}
