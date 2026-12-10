import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const maxFileBytes = 5 * 1024 * 1024;
const maxBodyBytes = maxFileBytes + 4096;
const applicationId = 0x44454154;
const storageCeilings = { ownerBytes: 50 * 1024 * 1024, totalBytes: 512 * 1024 * 1024, ownerFiles: 100, totalFiles: 2000 };
class CapacityError extends Error {}
function immediate(db, operation) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    db.exec("COMMIT");
    return value;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export const originalUploadId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const mediaType = /^multipart\/form-data;/i;
const safeName = name => typeof name === "string" && name.length <= 180 && name.trim() &&
  name.isWellFormed() && !/[\\/\p{Cc}]/u.test(name) && name !== "." && name !== "..";
const id = value => Number.isSafeInteger(value) && value > 0;
const validOwner = owner => id(owner?.accountId) && id(owner?.spaceId);
const sameOwner = (a, b) => validOwner(b) && a.spaceId === b.spaceId && a.accountId === b.accountId;

export function originalUploadStore(db, limits = {}) {
  const caps = { ...storageCeilings, ...limits };
  if (Object.keys(caps).length !== Object.keys(storageCeilings).length ||
      !Object.keys(storageCeilings).every(key => id(caps[key]) && caps[key] <= storageCeilings[key])) {
    throw new TypeError("Invalid upload capacity");
  }
  immediate(db, () => {
    const marker = db.prepare("PRAGMA application_id").get().application_id;
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (marker === applicationId && version === 1) return;
    if (marker !== 0 || version !== 0 || db.prepare("SELECT 1 AS item FROM sqlite_schema LIMIT 1").get()) {
      throw new Error("Not a dedicated attachment database");
    }
    db.exec(`
      CREATE TABLE original_uploads (
        id TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL,
        space_id INTEGER NOT NULL,
        filename TEXT NOT NULL,
        content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 5242880)
      ) STRICT;
      CREATE INDEX original_upload_owner ON original_uploads(account_id,space_id);
      PRAGMA application_id = ${applicationId};
      PRAGMA user_version = 1;
    `);
  });
  const total = db.prepare("SELECT count(*) AS files,coalesce(sum(length(content)),0) AS bytes FROM original_uploads");
  const perOwner = db.prepare("SELECT count(*) AS files,coalesce(sum(length(content)),0) AS bytes FROM original_uploads WHERE account_id=? AND space_id=?");
  const put = db.prepare("INSERT INTO original_uploads VALUES (?,?,?,?,?)");
  const get = db.prepare("SELECT filename,content FROM original_uploads WHERE id=? AND account_id=? AND space_id=?");
  const list = db.prepare("SELECT id,filename AS name,length(content) AS size FROM original_uploads WHERE account_id=? AND space_id=? ORDER BY rowid DESC LIMIT ?");
  return {
    save(owner, name, bytes) {
      if (!validOwner(owner) || !safeName(name) || !Buffer.isBuffer(bytes) ||
          bytes.length < 1 || bytes.length > maxFileBytes) throw new TypeError("Invalid attachment");
      const key = randomUUID();
      immediate(db, () => {
        const personal = perOwner.get(owner.accountId, owner.spaceId), all = total.get();
        if (personal.files >= caps.ownerFiles || all.files >= caps.totalFiles ||
            personal.bytes + bytes.length > caps.ownerBytes || all.bytes + bytes.length > caps.totalBytes) {
          throw new CapacityError("Attachment capacity reached");
        }
        put.run(key, owner.accountId, owner.spaceId, name, bytes);
      });
      return { id: key, name, size: bytes.length };
    },
    list(owner) {
      return validOwner(owner) ? list.all(owner.accountId, owner.spaceId, caps.ownerFiles) : [];
    },
    read(owner, key) {
      if (!validOwner(owner) || !originalUploadId.test(key)) return null;
      return get.get(key, owner.accountId, owner.spaceId) ?? null;
    }
  };
}

async function readFile(request, type) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBodyBytes) return { status: 413 };
    chunks.push(chunk);
  }
  try {
    const form = await new Request("http://127.0.0.1", {
      method: "POST", headers: { "Content-Type": type }, body: Buffer.concat(chunks, length)
    }).formData();
    const file = form.get("file");
    if ([...form.keys()].length !== 1 || !(file instanceof File) || !safeName(file.name) || !file.size) return { status: 400 };
    if (file.size > maxFileBytes) return { status: 413 };
    return { file };
  } catch { return { status: 400 }; }
}

// Dedicated backend, no login page, no user identity taken from request payload.
// Caller supplies original Java's real session verifier, and an exact allowed Origin.
export function createOriginalUploadHandler({ store, verifySession, uploadOrigin }) {
  if (!URL.canParse(uploadOrigin) || new URL(uploadOrigin).origin !== uploadOrigin ||
      !/^https?:/.test(uploadOrigin) || typeof verifySession !== "function") throw new TypeError("Invalid upload settings");
  return async (req, res) => {
    const reply = (status, data) => res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      ...(status === 413 ? { Connection: "close" } : {})
    }).end(JSON.stringify(data));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    try {
      const upload = req.method === "POST" && req.url === "/api/attachments";
      const list = req.method === "GET" && req.url === "/api/attachments";
      const download = req.method === "GET" && /^\/api\/attachments\/([\da-f-]+)$/.exec(req.url);
      if (!upload && !download && !list) return reply(404, { error: "not-found" });
      if (upload && req.headers.origin !== uploadOrigin) return reply(403, { error: "origin-rejected" });
      const owner = await verifySession(req.headers.cookie);
      if (!validOwner(owner)) return reply(401, { error: "sign-in-required" });
      if (list) return reply(200, { files: store.list(owner) });
      if (download) {
        const row = store.read(owner, download[1]);
        if (!row) return reply(404, { error: "not-found" });
        const filename = encodeURIComponent(row.filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
        return res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": row.content.length,
          "Content-Disposition": "attachment; filename*=UTF-8''" + filename
        }).end(row.content);
      }
      const type = req.headers["content-type"];
      if (typeof type !== "string" || !mediaType.test(type) || type.length > 256) {
        return reply(415, { error: "multipart-required" });
      }
      if (Number(req.headers["content-length"]) > maxBodyBytes) return reply(413, { error: "attachment-too-large" });
      const { file, status } = await readFile(req, type);
      if (!file) return reply(status, { error: status === 413 ? "attachment-too-large" : "invalid-attachment" });
      const bytes = Buffer.from(await file.arrayBuffer());
      if (!sameOwner(owner, await verifySession(req.headers.cookie))) {
        return reply(401, { error: "sign-in-required" });
      }
      return reply(201, store.save(owner, file.name, bytes));
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        if (error instanceof CapacityError) reply(507, { error: "attachment-capacity-reached" });
        else reply(503, { error: "attachment-service-unavailable" });
      }
    }
  };
}

export function createOriginalUploadServer(options) {
  return createServer({ headersTimeout: 5000, requestTimeout: 15000 }, createOriginalUploadHandler(options));
}
