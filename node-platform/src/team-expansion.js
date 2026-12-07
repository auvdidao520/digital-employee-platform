export const employeeRoles = Object.freeze({
  product: "产品", engineering: "技术", marketing: "市场"
});

export const validEmployeeRole = role => Object.hasOwn(employeeRoles, role);
export const validEmployeeQuota = quota => Number.isSafeInteger(quota) && quota >= 0 && quota <= 1000;
export const expansionTextLimits = Object.freeze({ name: 60, purpose: 300 });
// Four UTF-8 bytes per code point, each encoded as three form bytes, plus field names and role.
export const expansionFormByteLimit = 12 * (expansionTextLimits.name + expansionTextLimits.purpose) + 128;
const validText = (value, max) => typeof value === "string" && Boolean(value.trim()) &&
  [...value].length <= max && !/[\p{Cc}\u2028\u2029]/u.test(value);
export const validExpansion = ({ name, role, purpose }) =>
  validText(name, expansionTextLimits.name) && validEmployeeRole(role) && validText(purpose, expansionTextLimits.purpose);

export const teamExpansionMigration = `
  CREATE TABLE team_employee_quotas (
    space_id INTEGER PRIMARY KEY REFERENCES spaces(id),
    quota INTEGER NOT NULL CHECK (quota BETWEEN 0 AND 1000)
  ) STRICT;
  CREATE TABLE team_expansion_requests (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    name TEXT NOT NULL,
    role_tag TEXT NOT NULL CHECK (role_tag IN ('product', 'engineering', 'marketing')),
    purpose TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected')),
    member_id INTEGER REFERENCES team_members(id),
    CHECK ((state = 'approved') = (member_id IS NOT NULL))
  ) STRICT;
  CREATE INDEX expansion_requests_by_space ON team_expansion_requests (space_id, id DESC);
  CREATE UNIQUE INDEX pending_expansion_request ON team_expansion_requests (space_id, name, role_tag, purpose)
    WHERE state = 'pending';
`;

export const teamExpansionReviewMigration = `
  CREATE TABLE team_expansion_reviewers (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id)
  ) STRICT;
`;

export const validExpansionDecision = value => value === "approved" || value === "rejected";

export function teamExpansionStore(db, transaction, { ownerSpace, insertMember, audit }) {
  const capacityColumns = `COALESCE(q.quota,role.default_quota) AS quota, (
    SELECT COUNT(*) FROM team_members m WHERE m.space_id = s.id AND m.role = 'employee'
  ) AS used`;
  const quotaJoin = `LEFT JOIN team_employee_quotas q ON q.space_id = s.id
    LEFT JOIN team_role_profiles role ON role.space_id=s.id`;
  const manualQuota = db.prepare("SELECT quota FROM team_employee_quotas WHERE space_id=?");
  const capacity = db.prepare(`SELECT ${capacityColumns} FROM spaces s ${quotaJoin} WHERE s.id = ?`);
  const setQuota = db.prepare(`
    INSERT INTO team_employee_quotas VALUES (?, ?) ON CONFLICT (space_id) DO UPDATE SET quota = excluded.quota
  `);
  const current = db.prepare(`
    SELECT name, role_tag AS role, purpose, state, member_id AS memberId FROM team_expansion_requests
    WHERE space_id = ? ORDER BY id DESC LIMIT 50
  `);
  const create = db.prepare(`
    INSERT INTO team_expansion_requests (space_id,name,role_tag,purpose)
    SELECT id,?,?,? FROM spaces WHERE id = ? ON CONFLICT DO NOTHING RETURNING id
  `);
  const byId = db.prepare("SELECT * FROM team_expansion_requests WHERE space_id = ? AND id = ?");
  const pending = db.prepare(`
    SELECT id, name, role_tag AS role, purpose FROM team_expansion_requests
    WHERE space_id = ? AND state = 'pending' ORDER BY id LIMIT 50
  `);
  const finish = db.prepare("UPDATE team_expansion_requests SET state = ?, member_id = ? WHERE space_id = ? AND id = ?");
  const reviewer = db.prepare("SELECT 1 FROM team_expansion_reviewers WHERE account_id = ?");
  const reviewerForSpace = db.prepare("SELECT owner_id AS accountId FROM spaces WHERE id = ?");
  const grant = db.prepare("INSERT OR IGNORE INTO team_expansion_reviewers VALUES (?)");
  const revoke = db.prepare("DELETE FROM team_expansion_reviewers WHERE account_id = ?");
  const queue = db.prepare(`
    SELECT r.id, a.username, r.name, r.role_tag AS role, r.purpose, ${capacityColumns}
    FROM team_expansion_requests r JOIN spaces s ON r.space_id = s.id
    JOIN accounts a ON a.id = s.owner_id ${quotaJoin}
    WHERE r.state = 'pending' AND s.owner_id <> ?
      AND EXISTS (SELECT 1 FROM team_expansion_reviewers WHERE account_id = ?)
    ORDER BY r.id LIMIT 50
  `);
  const reviewTarget = db.prepare(`
    SELECT r.id, r.space_id AS spaceId, r.name, r.state
    FROM team_expansion_requests r JOIN spaces s ON r.space_id = s.id
    WHERE r.id = ? AND s.owner_id <> ?
  `);
  const canReview = accountId => Boolean(reviewer.get(accountId));
  function applyDecision(request, spaceId, decision, actorId = null) {
    if (!request || request.state !== "pending") return null;
    let memberId = null;
    let changedQuota = null;
    if (decision === "approved") {
      const { used, quota } = capacity.get(spaceId);
      // Approval grants one slot if necessary. Consume it by creating only this employee in the same transaction.
      if (quota !== null && used >= quota) {
        if (!validEmployeeQuota(used + 1)) return null;
        changedQuota = used + 1;
        setQuota.run(spaceId, changedQuota);
      }
      memberId = insertMember(spaceId, "employee", request.name).id;
    }
    finish.run(decision, memberId, spaceId, request.id);
    audit.record("request." + decision, spaceId, { actorId, requestId: request.id, memberId, quota: changedQuota });
    return { state: decision, memberId };
  }
  const validDecisionInput = (id, decision) => Number.isSafeInteger(id) && id > 0 && validExpansionDecision(decision);
  return {
    employeeQuotaForSpace: spaceId => capacity.get(spaceId) ?? null,
    employeeQuotaAllows(spaceId) {
      const row = capacity.get(spaceId);
      return row && (row.quota === null || row.used < row.quota);
    },
    setEmployeeQuota(owner, quota) {
      return transaction(() => {
        if (!validEmployeeQuota(quota)) return false;
        const spaceId = ownerSpace(owner);
        if (spaceId === undefined) return false;
        const current = capacity.get(spaceId);
        if (quota < current.used) return false;
        if (quota !== manualQuota.get(spaceId)?.quota) {
          setQuota.run(spaceId, quota);
          audit.record("quota.set", spaceId, { quota });
        }
        return true;
      });
    },
    expansionRequestsForSpace: spaceId => current.all(spaceId),
    pendingExpansionRequests(owner) {
      const spaceId = ownerSpace(owner);
      return spaceId === undefined ? null : pending.all(spaceId);
    },
    createExpansionRequest(spaceId, input) {
      if (!validExpansion(input)) return "invalid";
      return transaction(() => {
        if (!capacity.get(spaceId)) return "invalid";
        const { name, role, purpose } = input;
        return create.get(name.trim(), role, purpose.trim(), spaceId) ? "created" : "already-pending";
      });
    },
    decideExpansion(owner, id, decision) {
      if (!validDecisionInput(id, decision)) return null;
      return transaction(() => {
        const spaceId = ownerSpace(owner);
        const request = spaceId === undefined ? null : byId.get(spaceId, id);
        return applyDecision(request, spaceId, decision);
      });
    },
    canReviewExpansion: canReview,
    setExpansionReviewer(owner, enabled) {
      if (typeof enabled !== "boolean") return false;
      return transaction(() => {
        const spaceId = ownerSpace(owner);
        if (spaceId === undefined) return false;
        const { accountId } = reviewerForSpace.get(spaceId);
        const operation = (enabled ? grant : revoke).run(accountId);
        if (operation.changes) audit.record(enabled ? "reviewer.granted" : "reviewer.revoked", spaceId);
        return true;
      });
    },
    expansionReviewQueue(accountId) {
      return canReview(accountId) ? queue.all(accountId, accountId) : null;
    },
    reviewExpansion(accountId, id, decision) {
      if (!validDecisionInput(id, decision)) return "invalid";
      return transaction(() => {
        // Recheck the dedicated grant while holding the same write lock as the approval.
        if (!canReview(accountId)) return "forbidden";
        const request = reviewTarget.get(id, accountId);
        return applyDecision(request, request?.spaceId, decision, accountId)?.state ?? "unavailable";
      });
    }
  };
}
