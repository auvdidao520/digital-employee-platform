export function ownerPrincipalReader(db) {
  const find = db.prepare(`
    SELECT a.id AS accountId, s.id AS spaceId FROM accounts a
    JOIN spaces s ON s.owner_id = a.id WHERE a.id = ?
  `);
  return accountId => Number.isSafeInteger(accountId) && accountId > 0 ? find.get(accountId) ?? null : null;
}
