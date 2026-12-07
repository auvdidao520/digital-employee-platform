import { closeSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const applicationId = 0x4445504e;
const incompatibleDatabase = "拒绝打开非本平台或版本不兼容的数据库";
const schema = `
  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
    salt BLOB NOT NULL, hash BLOB NOT NULL
  ) STRICT;
  CREATE TABLE spaces (
    id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id)
  ) STRICT;
  CREATE TABLE sessions (
    digest TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
  ) STRICT;
  PRAGMA application_id = ${applicationId};
  PRAGMA user_version = 1;
`;

function checkDatabaseHeader(filename) {
  let file;
  try {
    file = openSync(filename, "r");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  try {
    // SQLite 文件头第 68 字节起记录 application_id。先检查，以免打开外部库触发恢复。
    const header = Buffer.alloc(72);
    const bytes = readSync(file, header, 0, header.length, 0);
    if (bytes > 0 && (bytes !== header.length ||
        header.toString("ascii", 0, 16) !== "SQLite format 3\0" ||
        header.readUInt32BE(68) !== applicationId)) {
      throw new Error(incompatibleDatabase);
    }
  } finally {
    closeSync(file);
  }
}

export function openStore(filename) {
  checkDatabaseHeader(filename);
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  function transaction(action) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = action();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  try {
    db.exec("PRAGMA busy_timeout = 2500");
    const { application_id: id } = db.prepare("PRAGMA application_id").get();
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (id !== applicationId || version !== 1) {
      transaction(() => {
        // 另一个进程可能已在取得写锁前完成初始化。
        const { application_id: lockedId } = db.prepare("PRAGMA application_id").get();
        const { user_version: lockedVersion } = db.prepare("PRAGMA user_version").get();
        if (lockedId === applicationId && lockedVersion === 1) return;
        if (lockedId || lockedVersion || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
          throw new Error(incompatibleDatabase);
        }
        db.exec(schema);
      });
    }

    const insertUser = db.prepare(`
      INSERT INTO accounts (username, display_name, salt, hash) VALUES (?, ?, ?, ?)
      ON CONFLICT (username) DO NOTHING RETURNING id
    `);
    const insertSpace = db.prepare("INSERT INTO spaces (owner_id) VALUES (?)");
    const findUser = db.prepare("SELECT id, salt, hash FROM accounts WHERE username = ?");
    const deleteSession = db.prepare("DELETE FROM sessions WHERE digest = ?");
    const deleteExpired = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
    const insertSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
    const findPrincipal = db.prepare(`
      SELECT a.id AS accountId, a.username, a.display_name AS displayName, p.id AS spaceId
      FROM sessions s JOIN accounts a ON a.id = s.account_id
      JOIN spaces p ON p.owner_id = a.id
      WHERE s.digest = ? AND s.expires_at > ?
    `);

    return {
      createAccount(username, displayName, { salt, hash }) {
        return transaction(() => {
          const account = insertUser.get(username, displayName, salt, hash);
          if (!account) return false;
          insertSpace.run(account.id);
          return true;
        });
      },
      accountCredentials: username => findUser.get(username),
      replaceSession(previousDigest, digest, accountId, now, expiresAt) {
        transaction(() => {
          if (previousDigest) deleteSession.run(previousDigest);
          deleteExpired.run(now);
          insertSession.run(digest, accountId, expiresAt);
        });
      },
      revokeSession: digest => deleteSession.run(digest),
      principalForSession: (digest, now) => findPrincipal.get(digest, now),
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
