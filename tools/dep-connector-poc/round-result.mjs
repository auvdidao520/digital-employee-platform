// Vika keeps historical text on the aggregate tasks row. Read the selected
// report for the event's own round in one SQLite snapshot instead.
export function prepareRoundResult(db) {
  const select = db.prepare(`
    WITH matching_rounds AS (
      SELECT task_id, round, ended_at_ms, outcome
      FROM task_rounds
      WHERE origin_source = 'dep' AND origin_event = ?
      LIMIT 2
    )
    SELECT m.task_id AS taskId, m.round, m.ended_at_ms AS endedAt, m.outcome,
           r.id AS reportId, r.summary, r.draft
    FROM matching_rounds m
    LEFT JOIN task_reports r ON r.task_id = m.task_id AND r.round = m.round
      AND r.state = 'done' AND m.outcome = 'done' AND m.ended_at_ms IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM task_report_deliveries d WHERE d.report_id = r.id
          AND d.while_working = 0 AND d.settled_by IS NOT 'handed_back'
      )
    LIMIT 2
  `);

  return function readRoundResult(eventId, { includeIdentity=false } = {}) {
    const rows = select.all(eventId);
    if (rows.length === 0) return { state: "not-observed" };
    if (rows.length > 1) return { state: "ambiguous" };
    const { taskId, round, endedAt, outcome, reportId, summary, draft } = rows[0];
    const observed = state => ({state,...(includeIdentity ? {taskId,round} : {})});
    if (outcome === "stopped" && endedAt !== null) return observed("stopped");
    if (outcome === "handed_back") return observed("handed-back");
    if (endedAt === null) return observed("in-progress");
    if (outcome !== "done") return observed("ended-without-result");
    if (reportId === null) return observed("awaiting-report");
    if (!summary.trim() && !draft.trim()) return { state: "no-result", taskId, round, reportId };
    return { state: "result", taskId, round, reportId, summary, draft };
  };
}
