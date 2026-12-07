export const teamAuditMigration = `
  CREATE TABLE team_admin_audit (
    id INTEGER PRIMARY KEY,
    action TEXT NOT NULL CHECK (action IN (
      'request.approved', 'request.rejected', 'quota.set', 'reviewer.granted', 'reviewer.revoked', 'employee.bound', 'member.registered'
    )),
    actor_account_id INTEGER REFERENCES accounts(id),
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    request_id INTEGER REFERENCES team_expansion_requests(id),
    member_id INTEGER REFERENCES team_members(id),
    quota INTEGER CHECK (quota BETWEEN 0 AND 1000),
    recorded_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX team_admin_audit_space ON team_admin_audit (space_id, id DESC);
`;

export function teamAuditStore(db, ownerSpace) {
  const insert = db.prepare(`
    INSERT INTO team_admin_audit (action, actor_account_id, space_id, request_id, member_id, quota, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const list = db.prepare(`
    SELECT l.id, l.action, COALESCE(a.username, 'host') AS actor,
           CASE WHEN a.id IS NULL THEN 'host' ELSE 'account' END AS actorKind,
           l.request_id AS requestId, l.member_id AS memberId, l.quota, l.recorded_at AS recordedAt
    FROM team_admin_audit l LEFT JOIN accounts a ON a.id = l.actor_account_id
    WHERE l.space_id = ? AND l.id < ? ORDER BY l.id DESC LIMIT 51
  `);
  return {
    record(action, spaceId, { actorId = null, requestId = null, memberId = null, quota = null } = {}) {
      insert.run(action, actorId, spaceId, requestId, memberId, quota, Date.now());
    },
    adminAuditForOwner(owner, before = Number.MAX_SAFE_INTEGER) {
      if (!Number.isSafeInteger(before) || before < 1) return null;
      const spaceId = ownerSpace(owner);
      if (spaceId === undefined) return null;
      const entries = list.all(spaceId, before);
      const hasMore = entries.length === 51;
      if (hasMore) entries.pop();
      return { entries, nextBefore: hasMore ? entries.at(-1).id : null };
    }
  };
}
