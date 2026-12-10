import { createHash, randomUUID } from "node:crypto";

export const originalLeaderDeliveryMigration = `
  CREATE TABLE IF NOT EXISTS original_leader_runtime_owners (
    marker TEXT PRIMARY KEY COLLATE NOCASE,
    owner TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS original_leader_deliveries (
    space_id INTEGER NOT NULL,
    account_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    destination TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    attempt_key TEXT NOT NULL UNIQUE,
    queued INTEGER NOT NULL DEFAULT 0 CHECK (queued IN (0, 1)),
    PRIMARY KEY (space_id, account_id, request_id)
  ) STRICT;
`;

function destinationFor(target) {
  return JSON.stringify([target.memberId, target.generation, target.bindingKey, target.expectedBinding, target.port]);
}

export function originalLeaderDeliveryLedger(db) {
  const claimRuntime = db.prepare(`
    INSERT INTO original_leader_runtime_owners VALUES (?,?) ON CONFLICT(marker) DO NOTHING
  `);
  const runtimeOwner = db.prepare("SELECT owner FROM original_leader_runtime_owners WHERE marker=?");
  const lookup = db.prepare(`
    SELECT destination, fingerprint, attempt_key AS key, queued
    FROM original_leader_deliveries
    WHERE space_id=? AND account_id=? AND request_id=?
  `);
  const reserve = db.prepare(`
    INSERT INTO original_leader_deliveries
      (space_id, account_id, request_id, destination, fingerprint, attempt_key)
    VALUES (?,?,?,?,?,?)
  `);
  const confirm = db.prepare(`
    UPDATE original_leader_deliveries SET queued=1
    WHERE space_id=? AND account_id=? AND request_id=? AND attempt_key=? AND destination=?
  `);
  function existing(target, requestId) {
    return lookup.get(target.spaceId, target.accountId, requestId);
  }
  function reserveAttempt(target, message, fingerprint) {
    const previous = existing(target, message.requestId);
    const destination = destinationFor(target);
    if (previous && (previous.destination !== destination || previous.fingerprint !== fingerprint)) {
      return { state: "request-conflict" };
    }
    const owner = JSON.stringify([target.accountId, target.spaceId, target.memberId, target.generation, target.bindingKey]);
    claimRuntime.run(target.expectedBinding, owner);
    if (runtimeOwner.get(target.expectedBinding)?.owner !== owner) return { state: "leader-unavailable" };
    if (previous) return { state: previous.queued ? "queued" : "reserved", key: previous.key };
    const key = target.spaceId + "-" + randomUUID();
    reserve.run(target.spaceId, target.accountId, message.requestId, destination, fingerprint, key);
    return { state: "reserved", key };
  }

  return {
    reserve(target, message) {
      const fingerprint = createHash("sha256").update(JSON.stringify([
        message.text, message.attachmentId, message.attachment.name, message.attachment.digest
      ])).digest("hex");
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = reserveAttempt(target, message, fingerprint);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    find(target, requestId) {
      const stored = existing(target, requestId);
      if (stored?.destination !== destinationFor(target)) return null;
      return { state: stored.queued ? "queued" : "reserved", key: stored.key };
    },
    markQueued(target, requestId, key) {
      return confirm.run(target.spaceId, target.accountId, requestId, key, destinationFor(target)).changes === 1;
    }
  };
}
