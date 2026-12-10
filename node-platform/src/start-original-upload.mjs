import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readPrivateJsonFile } from "./private-json.js";
import { createOriginalAppSessionVerifier } from "./original-app-session.mjs";
import { createOriginalUploadServer, originalUploadStore } from "./original-upload.mjs";
import { createOriginalLeaderRoutes } from "./original-leader-routes.mjs";
import { ownerPrincipalReader } from "./store.js";

function requirePrivatePath(path, isNewAllowed = false) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Storage must use an absolute path");
  const parent = dirname(path);
  const directory = lstatSync(parent);
  if (!directory.isDirectory() || (directory.mode & 0o077) || realpathSync(parent) !== parent) {
    throw new Error("Storage requires a dedicated private directory");
  }
  let file;
  try { file = lstatSync(path); }
  catch (error) {
    if (isNewAllowed && error.code === "ENOENT") return;
    throw error;
  }
  if (!file.isFile() || file.nlink !== 1 || (file.mode & 0o077) || realpathSync(path) !== path) throw new Error("Storage file must be private");
  return file;
}

process.umask(0o077);
try {
  if (process.argv.length !== 3) throw new Error("Usage: node start-original-upload.mjs /absolute/private/config.json");
  const config = readPrivateJsonFile(process.argv[2]);
  const { port, uploadOrigin, ownerDb, uploadDb, javaPort, contextPath, token, pairs } = config ?? {};
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === javaPort || ownerDb === uploadDb) {
    throw new Error("Use a distinct local port and a separate uploads database");
  }
  const ownerInfo = requirePrivatePath(ownerDb);
  const uploadInfo = requirePrivatePath(uploadDb, true);
  if (uploadInfo && uploadInfo.ino === ownerInfo.ino && uploadInfo.dev === ownerInfo.dev) {
    throw new Error("Attachment storage must not be the owner database");
  }
  const owners = new DatabaseSync(ownerDb, { readOnly: true });
  const verifySession = createOriginalAppSessionVerifier({
    javaPort, contextPath, token, pairs, readCurrentOwner: ownerPrincipalReader(owners)
  });
  const files = new DatabaseSync(uploadDb);
  const store = originalUploadStore(files);
  const leaderAttachments = config.leaderApprovals === undefined ? null : createOriginalLeaderRoutes({
    owners, files, store, verifySession, uploadOrigin, leaderApprovals: config.leaderApprovals,
    excludedPorts: [port, javaPort], sessionToken: token
  });
  const server = createOriginalUploadServer({ store, verifySession, uploadOrigin, leaderAttachments });
  server.once("error", () => {
    console.error("Original upload service could not listen on its configured loopback port");
    process.exitCode = 1;
    files.close();
    owners.close();
  });
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => server.close(() => { files.close(); owners.close(); }));
  }
  server.listen(port, "127.0.0.1");
} catch {
  console.error("Original upload service configuration or storage unavailable");
  process.exitCode = 1;
}
