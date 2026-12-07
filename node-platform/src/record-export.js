import { dispatchState } from "./dispatch-state.js";

export const recordExportLimit = 2_000;

export function recordExportStore(db) {
  const rows = db.prepare(`
    SELECT i.title, m.name AS employee, k.anchor, a.intent_id IS NOT NULL AS accepted,
           d.intent_id IS NOT NULL AS reserved, r.intent_id IS NOT NULL AS hasReport,
           f.intent_id IS NOT NULL AS hasAttachment, v.decision, v.reason, v.reviewed_at AS reviewedAt
    FROM dispatch_intents i
    JOIN dispatch_public_anchors k ON k.intent_id=i.id
    JOIN team_members m ON m.id=i.member_id AND m.space_id=i.space_id
    LEFT JOIN dispatch_destinations d ON d.intent_id=i.id
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=i.id
    LEFT JOIN dispatch_attachments f ON f.intent_id=i.id
    LEFT JOIN task_owner_reviews v ON v.intent_id=r.intent_id
    WHERE i.space_id=? ORDER BY i.id DESC LIMIT ?
  `);
  return (spaceId, generatedAt) => {
    const results = rows.all(spaceId, recordExportLimit + 1);
    if (results.length > recordExportLimit) return { state:"too-many" };
    const records = results.map(row => {
      const afterDraft = row.accepted || row.reserved;
      return {
        title: row.title,
        employee: row.employee,
        status: afterDraft ? dispatchState(row) : "draft",
        source: afterDraft ? "/tasks/detail?anchor=" + row.anchor : "/tasks",
        reportAvailable: Boolean(row.hasReport),
        hasAttachment: Boolean(row.hasAttachment),
        review: row.decision ? { decision: row.decision, reason: row.reason, reviewedAt: row.reviewedAt } : null
      };
    });
    return { state:"ready", value: { version:1, generatedAt, records } };
  };
}
