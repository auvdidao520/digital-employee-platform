import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const textAttachmentMaxBytes = 4096;
export const workOrderKeyPattern = /^[1-9]\d{0,15}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i;
export const chatAttachmentMessageId = /^dep-chat-msg-[A-Za-z0-9_-]{43}$/;
export const chatAttachmentCapability = /^file_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const chatAttachmentStorageKey = /^dep-chat-file-[A-Za-z0-9_-]{43}$/;
export const chatAttachmentFileKey = (actorId, uploadId) => "dep-chat-file-" + createHash("sha256")
  .update(JSON.stringify([actorId, uploadId])).digest("base64url");
export const chatEventIdFor = messageId => "dep-chat-event-" + createHash("sha256")
  .update(JSON.stringify([messageId])).digest("base64url");
const digestOf = bytes => createHash("sha256").update(bytes).digest("hex");
const validName = name => typeof name === "string" && name.length <= 120 &&
  name.toLowerCase().endsWith(".txt") && !/[\\/\p{Cc}]/u.test(name) && name.isWellFormed();

export function parseTextAttachment(input) {
  if (!input || Object.keys(input).length !== 2 || !validName(input.name) ||
      typeof input.content !== "string" || input.content.length > Math.ceil(textAttachmentMaxBytes / 3) * 4) return null;
  const bytes = Buffer.from(input.content, "base64");
  if (!bytes.length || bytes.length > textAttachmentMaxBytes || bytes.includes(0) ||
      bytes.toString("base64") !== input.content) return null;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
  return { name: input.name, bytes, digest: digestOf(bytes) };
}

export function attachmentReference({ name, bytes, digest }) {
  return { id: digest, type: "file", name, size: bytes.length };
}

function privateFile(stateDir, key) {
  if (!workOrderKeyPattern.test(key) && !chatAttachmentStorageKey.test(key)) throw new Error("Invalid attachment reference");
  const dir = join(stateDir, "attachments");
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw new Error("Attachment directory is not private");
  return join(dir, key + ".txt");
}

export function verifiedAttachment(stateDir, key, { id, size, name }) {
  const path = privateFile(stateDir, key);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || !validName(name) ||
        stat.size !== size || size > textAttachmentMaxBytes || digestOf(readFileSync(fd)) !== id) {
      throw new Error("Attachment verification failed");
    }
  } finally { closeSync(fd); }
  return { kind: "file", path, name, size, mime_type: "text/plain" };
}

export function storeTextAttachment(stateDir, key, attachment) {
  mkdirSync(join(stateDir, "attachments"), { recursive: true, mode: 0o700 });
  const path = privateFile(stateDir, key);
  const temporary = path + "." + randomUUID();
  try {
    writeFileSync(temporary, attachment.bytes, { flag: "wx", mode: 0o600, flush: true });
    try { linkSync(temporary, path); } catch (error) { if (error.code !== "EEXIST") throw error; }
  } finally { rmSync(temporary, { force: true }); }
  return verifiedAttachment(stateDir, key, attachmentReference(attachment));
}

// Reuse a verified immutable copy, or restore it from the authorized source bytes.
export function ensureTextAttachment(stateDir, key, attachment) {
  try { return verifiedAttachment(stateDir, key, attachmentReference(attachment)); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return storeTextAttachment(stateDir, key, attachment);
}
