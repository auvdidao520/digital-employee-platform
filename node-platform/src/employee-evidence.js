import { positiveSafeInteger } from "./vika-identifiers.js";

export function parseEvidenceEmployee(value) {
  if (value === "all" || value === "") return null;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) return undefined;
  const id = Number(value);
  return positiveSafeInteger(id) ? id : undefined;
}

export function evidenceFilterHref(value) {
  if (value === "all") return "/team/evidence";
  return "/team/evidence?" + new URLSearchParams({ employee: value });
}

export function employeeEvidenceStore(db, transaction) {
  const employees = db.prepare(`
    SELECT id,name FROM team_members WHERE space_id=? AND role='employee' ORDER BY id
  `);
  const totals = db.prepare(`
    SELECT m.id,m.name,COUNT(a.intent_id) AS accepted, COUNT(r.intent_id) AS reports,
           COALESCE(SUM(v.decision='accepted'),0) AS approved,
           COALESCE(SUM(v.decision='returned'),0) AS returned
    FROM team_members m
    LEFT JOIN dispatch_intents i ON i.member_id=m.id AND i.space_id=m.space_id
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=a.intent_id
    LEFT JOIN task_owner_reviews v ON v.intent_id=r.intent_id
    WHERE m.space_id=? AND m.role='employee' AND (? IS NULL OR m.id=?)
    GROUP BY m.id ORDER BY m.id
  `);
  const samples = db.prepare(`
    SELECT k.anchor,i.title,m.name,v.decision,v.reviewed_at AS reviewedAt
    FROM dispatch_results r
    JOIN dispatch_intents i ON i.id=r.intent_id
    JOIN dispatch_public_anchors k ON k.intent_id=i.id
    JOIN team_members m ON m.id=i.member_id AND m.space_id=i.space_id
    LEFT JOIN task_owner_reviews v ON v.intent_id=r.intent_id
    WHERE i.space_id=? AND m.role='employee' AND (? IS NULL OR m.id=?)
    ORDER BY i.id DESC LIMIT 30
  `);
  return (spaceId, employee) => transaction(() => {
    const roster = employees.all(spaceId);
    if (employee !== null && !roster.some(row => row.id === employee)) return null;
    return { roster, employee, totals: totals.all(spaceId, employee, employee),
      samples: samples.all(spaceId, employee, employee) };
  }, "read");
}
