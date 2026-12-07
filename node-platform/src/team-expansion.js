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

export function teamExpansionStore(db, transaction, { ownerSpace, insertMember }) {
  const capacity = db.prepare(`
    SELECT q.quota, (SELECT COUNT(*) FROM team_members m WHERE m.space_id = s.id AND m.role = 'employee') AS used
    FROM spaces s LEFT JOIN team_employee_quotas q ON q.space_id = s.id WHERE s.id = ?
  `);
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
        if (spaceId === undefined || quota < capacity.get(spaceId).used) return false;
        setQuota.run(spaceId, quota);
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
      if (!Number.isSafeInteger(id) || id <= 0 || !["approved", "rejected"].includes(decision)) return null;
      return transaction(() => {
        const spaceId = ownerSpace(owner);
        const request = spaceId === undefined ? null : byId.get(spaceId, id);
        if (!request || request.state !== "pending") return null;
        let memberId = null;
        if (decision === "approved") {
          const { used, quota } = capacity.get(spaceId);
          // Approval grants one slot if necessary. Consume it by creating only this employee in the same transaction.
          if (quota !== null && used >= quota) {
            if (!validEmployeeQuota(used + 1)) return null;
            setQuota.run(spaceId, used + 1);
          }
          memberId = insertMember(spaceId, "employee", request.name).id;
        }
        finish.run(decision, memberId, spaceId, id);
        return { state: decision, memberId };
      });
    }
  };
}
