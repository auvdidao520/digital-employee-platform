import { runtimeOwnedByOtherBinding, runtimeOwnerIndexMigration } from "./runtime-owner.js";
import { deliveryArchiveMigration, deliveryArchiveStore } from "./delivery-archive.js";
import { memberBindingRotateStore } from "./member-binding-rotate.js";
import { memberDispatchControlMigration, memberDispatchControlStore } from "./member-dispatch-control.js";
import { teamRoleProfileMigration, teamRoleProfileStore } from "./team-role-profile.js";
import { leaderGoalsMigration, leaderGoalStore } from "./leader-goal-store.js";
import { memberKnowledgeMigration, memberKnowledgeGrantStore } from "./member-knowledge-grants.js";
import { workFollowupsMigration, workFollowupsStore } from "./work-followups.js";
import { dailyScheduleMigration, dailyScheduleStore } from "./daily-schedules.js";
import { leaderSummaryStore } from "./leader-summary.js";
import { taskTriageMigration, taskTriageStore, terminalStopMigration } from "./task-triage.js";
import { conversationHistoryMigration, conversationHistoryStore } from "./conversation-history.js";
import { employeeEvidenceStore } from "./employee-evidence.js";
import { recordExportStore } from "./record-export.js";
import { taskReviewMigration, taskReviewStore } from "./task-reviews.js";
import { knowledgeImportMigration, knowledgeImportStore } from "./knowledge-imports.js";
import { dispatchPublicAnchorsMigration } from "./dispatch-anchors.js";
import { listTeamAudit, teamAuditMigration, teamAuditWriter } from "./team-audit.js";
import { teamExpansionMigration, teamExpansionReviewMigration, teamExpansionStore } from "./team-expansion.js";
import { closeSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dispatchAttachmentMigration, dispatchDestinationMigration, dispatchIntentStore, dispatchMigration } from "./dispatch-intents.js";
import { dispatchResultStore, dispatchResultMigration } from "./dispatch-results.js";

const applicationId = 0x4445504e;
const incompatibleDatabase = "拒绝打开非本平台或版本不兼容的数据库";
const migrations = [`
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
`, `
  CREATE TABLE team_members (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    role TEXT NOT NULL CHECK (role IN ('leader', 'employee')),
    name TEXT NOT NULL,
    binding_key TEXT NOT NULL UNIQUE
  ) STRICT;
  CREATE UNIQUE INDEX one_leader_per_space ON team_members (space_id) WHERE role = 'leader';
  CREATE INDEX team_members_space ON team_members (space_id, id);
`, `
  ALTER TABLE team_members RENAME TO legacy_team_members;
  CREATE TABLE team_members (
    id INTEGER PRIMARY KEY,
    space_id INTEGER NOT NULL REFERENCES spaces(id),
    role TEXT NOT NULL CHECK (role IN ('leader', 'employee')),
    name TEXT NOT NULL
  ) STRICT;
  INSERT INTO team_members SELECT id, space_id, role, name FROM legacy_team_members;
  CREATE TABLE vika_bindings (
    member_id INTEGER NOT NULL REFERENCES team_members(id),
    generation INTEGER NOT NULL CHECK (generation > 0),
    binding_key TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('pending_verification', 'archived')),
    PRIMARY KEY (member_id, generation)
  ) STRICT;
  CREATE UNIQUE INDEX one_current_vika_binding_per_member
    ON vika_bindings (member_id) WHERE state <> 'archived';
  INSERT INTO vika_bindings (member_id, generation, binding_key, state)
    SELECT id, 1, binding_key, 'pending_verification' FROM legacy_team_members;
  DROP TABLE legacy_team_members;
  CREATE UNIQUE INDEX one_leader_per_space ON team_members (space_id) WHERE role = 'leader';
  CREATE INDEX team_members_space ON team_members (space_id, id);
`, dispatchMigration, dispatchResultMigration, dispatchDestinationMigration, dispatchAttachmentMigration, teamExpansionMigration, teamExpansionReviewMigration, teamAuditMigration, dispatchPublicAnchorsMigration, knowledgeImportMigration, taskReviewMigration, conversationHistoryMigration, taskTriageMigration, dailyScheduleMigration, workFollowupsMigration, terminalStopMigration, leaderGoalsMigration, memberKnowledgeMigration, teamRoleProfileMigration, memberDispatchControlMigration, deliveryArchiveMigration, runtimeOwnerIndexMigration];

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

function withCurrentReadDatabase(filename, action) {
  checkDatabaseHeader(filename);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    if (db.prepare("PRAGMA application_id").get().application_id !== applicationId ||
        db.prepare("PRAGMA user_version").get().user_version !== migrations.length) {
      throw new Error(incompatibleDatabase);
    }
    return action(db);
  } finally { db.close(); }
}

export function readMemberBinding(filename, owner, binding, marker=null) {
  return withCurrentReadDatabase(filename, db => {
    const query = db.prepare(`
      SELECT m.space_id AS spaceId,m.id AS memberId,b.generation FROM vika_bindings b JOIN team_members m ON m.id = b.member_id
      JOIN spaces s ON s.id = m.space_id JOIN accounts a ON a.id = s.owner_id
      WHERE a.username = ? AND b.binding_key = ? AND b.state = 'pending_verification'
    `);
    const current=query.get(owner,binding);
    return Boolean(current && (marker===null ||
      !runtimeOwnedByOtherBinding(db)(current.spaceId,current.memberId,current.generation,marker)));
  });
}

function ownerSpaceLookup(db) {
  const find = db.prepare("SELECT s.id FROM spaces s JOIN accounts a ON a.id = s.owner_id WHERE a.username = ?");
  return owner => find.get(owner)?.id;
}

export function readTeamAdminAudit(filename, owner, before) {
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return null;
  return withCurrentReadDatabase(filename, db => {
    const spaceId = ownerSpaceLookup(db)(owner);
    return spaceId === undefined ? null : listTeamAudit(db, spaceId, before);
  });
}

export function ownerPrincipalReader(db) {
  const find = db.prepare(`
    SELECT a.id AS accountId, s.id AS spaceId FROM accounts a
    JOIN spaces s ON s.owner_id = a.id WHERE a.id = ?
  `);
  return accountId => Number.isSafeInteger(accountId) && accountId > 0 ? find.get(accountId) ?? null : null;
}

export function openStore(filename) {
  checkDatabaseHeader(filename);
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  function transaction(action, mode = "write") {
    db.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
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
    function stamp() {
      return [db.prepare("PRAGMA application_id").get().application_id,
        db.prepare("PRAGMA user_version").get().user_version];
    }
    const isCurrent = ([id, version]) => id === applicationId && version === migrations.length;
    if (!isCurrent(stamp())) {
      transaction(() => {
        // 取得写锁后再读版本，避免并发进程重复执行升级。
        const [id, version] = stamp();
        const empty = id === 0 && version === 0 &&
          !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
        if (!empty && (id !== applicationId || version < 1 || version > migrations.length)) {
          throw new Error(incompatibleDatabase);
        }
        for (let next = version; next < migrations.length; next++) {
          const migration = migrations[next];
          if (typeof migration === "function") migration(db);
          else db.exec(migration);
        }
        db.exec("PRAGMA user_version = " + migrations.length);
      });
    }

    const insertUser = db.prepare(`
      INSERT INTO accounts (username, display_name, salt, hash) VALUES (?, ?, ?, ?)
      ON CONFLICT (username) DO NOTHING RETURNING id
    `);
    const insertSpace = db.prepare("INSERT INTO spaces (owner_id) VALUES (?)");
    const findUser = db.prepare("SELECT id, salt, hash FROM accounts WHERE username = ?");
    const findOwnerPrincipal = ownerPrincipalReader(db);
    const matchingCredentials = db.prepare("SELECT 1 FROM accounts WHERE id = ? AND salt = ? AND hash = ?");
    const updatePassword = db.prepare(`
      UPDATE accounts SET salt = ?, hash = ?
      WHERE id = ? AND salt = ? AND hash = ? AND EXISTS (
        SELECT 1 FROM sessions WHERE digest = ? AND account_id = accounts.id AND expires_at > ?
      )
    `);
    const deleteAccountSessions = db.prepare("DELETE FROM sessions WHERE account_id = ?");
    const deleteSession = db.prepare("DELETE FROM sessions WHERE digest = ?");
    const deleteExpired = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");
    const insertSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
    const insertMember = db.prepare(`
      INSERT INTO team_members (space_id, role, name) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING id
    `);
    const findUnboundEmployee = db.prepare(`
      SELECT 1 FROM team_members m JOIN team_expansion_requests r ON r.member_id = m.id AND r.space_id = m.space_id
      WHERE m.space_id = ? AND m.id = ? AND m.role = 'employee' AND r.state = 'approved'
        AND NOT EXISTS (SELECT 1 FROM vika_bindings b WHERE b.member_id = m.id)
    `);
    const findBindingKey = db.prepare("SELECT 1 FROM vika_bindings WHERE binding_key = ?");
    const insertBinding = db.prepare(`
      INSERT INTO vika_bindings (member_id, generation, binding_key, state)
      VALUES (?, 1, ?, 'pending_verification')
    `);
    const listMembers = db.prepare(`
      SELECT m.id,m.role,m.name,b.state AS bindingState,b.generation AS bindingGeneration,
        p.member_id IS NOT NULL AS dispatchPaused
      FROM team_members m
      LEFT JOIN vika_bindings b ON b.member_id=m.id AND b.generation=(
        SELECT b2.generation FROM vika_bindings b2 WHERE b2.member_id=m.id
        ORDER BY b2.state='archived',b2.generation DESC LIMIT 1
      )
      LEFT JOIN member_dispatch_pauses p ON p.space_id=m.space_id AND p.member_id=m.id AND p.generation=b.generation
      WHERE m.space_id=?
      ORDER BY m.role = 'leader' DESC, m.id
    `);
    const findPrincipal = db.prepare(`
      SELECT a.id AS accountId, a.username, a.display_name AS displayName, p.id AS spaceId
      FROM sessions s JOIN accounts a ON a.id = s.account_id
      JOIN spaces p ON p.owner_id = a.id
      WHERE s.digest = ? AND s.expires_at > ?
    `);

    const intents = dispatchIntentStore(db, transaction);
    const ownerSpace = ownerSpaceLookup(db);
    const addMember = (...args) => insertMember.get(...args);
    const audit = teamAuditWriter(db);
    const expansion = teamExpansionStore(db, transaction, { ownerSpace, insertMember: addMember, audit });
    const results = dispatchResultStore(db, transaction, intents.dispatchIntentForSpace);
    return {
      ...intents,
      ...expansion,
      ...teamRoleProfileStore(db,transaction,{ownerSpace,capacity:expansion.employeeQuotaForSpace}),
      ...knowledgeImportStore(db, transaction),
      ...taskReviewStore(db, transaction),
      ...conversationHistoryStore(db, transaction),
      ...taskTriageStore(db, transaction, intents.dispatchIntentForSpace),
      ...dailyScheduleStore(db, transaction),
      ...workFollowupsStore(db, transaction),
      ...leaderGoalStore(db, transaction),
      ...memberKnowledgeGrantStore(db, transaction),
      ...memberDispatchControlStore(db,transaction),
      ...deliveryArchiveStore(db,transaction),
      ...memberBindingRotateStore(db,transaction,{ownerSpace,audit}),
      employeeEvidenceForSpace: employeeEvidenceStore(db, transaction),
      leaderSummaryForSpace: leaderSummaryStore(db, transaction),
      accountRecordsForExport: recordExportStore(db),
      ...results,
      taskBoardForSpace(spaceId) {
        // The draft and receipt views must classify each attempt from the same read snapshot.
        return transaction(() => ({
          drafts: intents.dispatchDraftsForSpace(spaceId), records: results.conversationsForSpace(spaceId, true)
        }), "read");
      },
      createAccount(username, displayName, { salt, hash }) {
        return transaction(() => {
          const account = insertUser.get(username, displayName, salt, hash);
          if (!account) return false;
          insertSpace.run(account.id);
          return true;
        });
      },
      registerMember(owner, role, name, binding) {
        return transaction(() => {
          const space = ownerSpace(owner);
          if (space === undefined || findBindingKey.get(binding) ||
              (role === "employee" && !expansion.employeeQuotaAllows(space))) return false;
          const member = addMember(space, role, name);
          if (!member) return false;
          insertBinding.run(member.id, binding);
          audit.record("member.registered", space, { memberId: member.id });
          return true;
        });
      },
      bindApprovedEmployee(owner, memberId, binding) {
        return transaction(() => {
          const space = ownerSpace(owner);
          if (space === undefined || !findUnboundEmployee.get(space, memberId) || findBindingKey.get(binding)) return false;
          insertBinding.run(memberId, binding);
          audit.record("employee.bound", space, { memberId });
          return true;
        });
      },
      membersForSpace: spaceId => listMembers.all(spaceId),
      accountCredentials: username => findUser.get(username),
      replaceSession(previousDigest, digest, account, now, expiresAt) {
        return transaction(() => {
          // A sign-in that verified the old hash before a password change cannot recreate a session.
          if (!matchingCredentials.get(account.id, account.salt, account.hash)) return false;
          if (previousDigest) deleteSession.run(previousDigest);
          deleteExpired.run(now);
          insertSession.run(digest, account.id, expiresAt);
          return true;
        });
      },
      changePassword(account, digest, next, now) {
        return transaction(() => {
          const result = updatePassword.run(next.salt, next.hash, account.id, account.salt, account.hash, digest, now);
          if (!result.changes) return false;
          deleteAccountSessions.run(account.id);
          return true;
        });
      },
      revokeSession: digest => deleteSession.run(digest),
      principalForSession: (digest, now) => findPrincipal.get(digest, now),
      ownerPrincipalForAccount: findOwnerPrincipal,
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
