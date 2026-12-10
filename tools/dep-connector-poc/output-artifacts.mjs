import { createHash } from "node:crypto";

export const maxArtifactBytes = 64 * 1024;
export const artifactIdPattern = /^[a-f0-9]{64}(?![\s\S])/;
const safeName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.(?:txt|md)(?![\s\S])/;

export function artifactId(name, digest) {
  return createHash("sha256").update(name).update("\0").update(digest).digest("hex");
}

export function artifactDigest(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

// Read only explicit, flat, digest-bound publications from this round's
// selected final report, never from aggregate task history or arbitrary links.
export function declaredArtifacts(report) {
  const declarations=new Map();
  const line=/^\[\[dep-output:([a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.(?:txt|md)) sha256=([a-f0-9]{64})\]\]$/;
  for (const text of [report?.summary,report?.draft]) {
    if (typeof text!=="string") continue;
    for (const row of text.split(/\r?\n/)) {
      const match=line.exec(row);
      if (!match) continue;
      const [,name,digest]=match;
      if (declarations.has(name) && declarations.get(name)!==digest) declarations.set(name,null);
      else declarations.set(name,digest);
      if (declarations.size>20) return [];
    }
  }
  return [...declarations].filter(([,digest])=>digest!==null).slice(0,5)
    .map(([name,digest])=>({id:artifactId(name,digest),name,digest}));
}

export function validArtifactMetadata(entry) {
  return Boolean(entry && typeof entry.name==="string" && safeName.test(entry.name) &&
    typeof entry.digest==="string" && artifactIdPattern.test(entry.digest) &&
    typeof entry.id==="string" && entry.id===artifactId(entry.name,entry.digest) &&
    Number.isInteger(entry.size) && entry.size>=0 && entry.size<=maxArtifactBytes);
}

export function verifiedTextArtifact(bytes, digest) {
  if (bytes.length>maxArtifactBytes || artifactDigest(bytes)!==digest) return false;
  try { new TextDecoder("utf-8",{fatal:true}).decode(bytes); return true; }
  catch { return false; }
}

export function checkedArtifactBytes(entry) {
  if (!validArtifactMetadata(entry) || typeof entry.contents!=="string" ||
      entry.contents.length>Math.ceil(maxArtifactBytes/3)*4) return null;
  const bytes=Buffer.from(entry.contents,"base64");
  if (bytes.length!==entry.size || bytes.toString("base64")!==entry.contents || !verifiedTextArtifact(bytes,entry.digest)) return null;
  return bytes;
}
