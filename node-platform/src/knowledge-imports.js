import { createHash, randomUUID } from "node:crypto";

export const maxKnowledgeImportBytes = 4 * 1024;
export const knowledgeImportTicketPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/;
const maxLeaseMs = 30_000;
export const isManagedKnowledgeImport = name => /^import-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(md|txt)$/.test(name);

export function parseKnowledgeImport(name, source) {
  if (typeof name !== "string" || !name.toLowerCase().match(/\.(?:md|txt)(?![\s\S])/) ||
      [...name].length > 96 || /[\\/\p{Cc}\u2028\u2029]/u.test(name) || !name.isWellFormed() ||
      !Buffer.isBuffer(source) || !source.length || source.length > maxKnowledgeImportBytes || source.includes(0)) return null;
  try {
    const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(source);
    return body.trim() ? { name, body, extension: name.toLowerCase().split(".").at(-1) } : null;
  } catch { return null; }
}

export const knowledgeImportMigration = `
  CREATE TABLE knowledge_imports (
    id TEXT NOT NULL,
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    title TEXT NOT NULL,
    source TEXT,
    source_digest TEXT NOT NULL,
    saved_as TEXT NOT NULL UNIQUE,
    target TEXT NOT NULL,
    scope TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('processing', 'failed', 'uncertain', 'indexed')),
    lease_until INTEGER NOT NULL,
    lease_id TEXT NOT NULL,
    PRIMARY KEY (space_id,id),
    CHECK ((state = 'indexed') = (source IS NULL))
  ) STRICT;
`;

export function knowledgeImportStore(db, transaction) {
  const byId = db.prepare(`
    SELECT title, source_digest AS digest, saved_as AS file, target, scope, state, lease_until AS leaseUntil, lease_id AS lease
    FROM knowledge_imports WHERE space_id = ? AND id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO knowledge_imports (space_id,id,title,source,source_digest,saved_as,target,scope,state,lease_until,lease_id)
    VALUES (?,?,?,?,?,?,?,?,'processing',?,?) ON CONFLICT DO NOTHING RETURNING id
  `);
  const claim = db.prepare(`
    UPDATE knowledge_imports SET state='processing', lease_until=?, lease_id=?
    WHERE space_id=? AND id=? AND target=? AND (state='failed' OR (state IN ('processing','uncertain') AND lease_until<=?))
    RETURNING title, source, saved_as AS file
  `);
  const finish = db.prepare(`
    UPDATE knowledge_imports SET state=?, source=CASE WHEN ?='indexed' THEN NULL ELSE source END WHERE space_id=? AND id=? AND lease_id=? AND state='processing'
  `);
  const recent = db.prepare(`
    SELECT id, title, state, lease_until AS leaseUntil FROM knowledge_imports
    WHERE space_id=? AND ((state='indexed' AND scope=?) OR (state<>'indexed' AND target=?)) ORDER BY rowid DESC LIMIT 20
  `);
  const visible = db.prepare(`
    SELECT title FROM knowledge_imports WHERE space_id=? AND saved_as=? AND scope=? AND state='indexed'
  `);
  const currentState = (row, now) => row.state === "processing" && row.leaseUntil <= now ? "uncertain" : row.state;
  return {
    beginKnowledgeImport(spaceId, ticket, upload, now, { scope, target }) {
      if (!knowledgeImportTicketPattern.test(ticket)) return { state: "invalid" };
      const digest = createHash("sha256").update(upload.body).digest("hex");
      return transaction(() => {
        const existing = byId.get(spaceId, ticket);
        if (existing) {
          if (existing.target !== target || existing.title !== upload.name || existing.digest !== digest) return { state: "conflict" };
          // Repeated post never starts another request. Explicit retry handles failures.
          return { state: "saved" };
        }
        const lease = randomUUID();
        const file = "import-" + randomUUID() + "." + upload.extension;
        return insert.get(spaceId, ticket, upload.name, upload.body, digest, file, target, scope, now + maxLeaseMs, lease)
          ? { state: "processing", lease, file, body: upload.body }
          : { state: "conflict" };
      });
    },
    retryKnowledgeImport(spaceId, ticket, now, target) {
      if (!knowledgeImportTicketPattern.test(ticket)) return null;
      return transaction(() => {
        const lease = randomUUID();
        const operation = claim.get(now + maxLeaseMs, lease, spaceId, ticket, target, now);
        return operation ? { lease, file: operation.file, body: operation.source } : null;
      });
    },
    finishKnowledgeImport(spaceId, ticket, lease, state) {
      if (state !== "indexed" && state !== "failed" && state !== "uncertain") return false;
      return finish.run(state, state, spaceId, ticket, lease).changes === 1;
    },
    knowledgeImportForSpace(spaceId, ticket, now, { scope, target }) {
      if (!knowledgeImportTicketPattern.test(ticket)) return null;
      const row = byId.get(spaceId, ticket);
      if (!row || (row.state === "indexed" ? row.scope !== scope : row.target !== target)) return null;
      const state = currentState(row, now);
      return { title: row.title, file: row.file, state, mayRetry: state === "failed" || (state === "uncertain" && row.leaseUntil <= now) };
    },
    knowledgeImportsForSpace(spaceId, now, { scope, target }) {
      return recent.all(spaceId, scope, target).map(row => ({ id: row.id, title: row.title, state: currentState(row, now) }));
    },
    publishedKnowledgeTitle(spaceId, file, scope) {
      return visible.get(spaceId, file, scope)?.title ?? null;
    }
  };
}
