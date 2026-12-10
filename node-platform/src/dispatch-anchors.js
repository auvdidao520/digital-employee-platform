import { createHmac } from "node:crypto";

// Use a domain-separated digest instead of sharing the private attempt nonce.
export const dispatchAnchor = nonce => "dispatch-" +
  createHmac("sha256", nonce).update("dep:conversation-anchor:v1").digest("base64url");

export function insertDispatchAnchorStatement(db) {
  return db.prepare("INSERT INTO dispatch_public_anchors (intent_id, anchor) VALUES (?, ?)");
}

export function dispatchPublicAnchorsMigration(db) {
  db.exec(`
    CREATE TABLE dispatch_public_anchors (
      intent_id INTEGER PRIMARY KEY REFERENCES dispatch_intents(id) ON DELETE CASCADE,
      anchor TEXT NOT NULL UNIQUE
    ) STRICT;
  `);
  const insert = insertDispatchAnchorStatement(db);
  for (const { id, attempt_nonce } of db.prepare("SELECT id, attempt_nonce FROM dispatch_intents").iterate()) {
    insert.run(id, dispatchAnchor(attempt_nonce));
  }
}
