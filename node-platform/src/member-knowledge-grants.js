import { randomUUID } from "node:crypto";

export const memberKnowledgeMigration = `
  CREATE TABLE member_knowledge_grants (
    space_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    binding_key TEXT NOT NULL,
    knowledge_scope TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    grant_id TEXT NOT NULL,
    PRIMARY KEY (space_id,member_id),
    FOREIGN KEY (space_id,member_id) REFERENCES team_members(space_id,id),
    FOREIGN KEY (member_id,generation) REFERENCES vika_bindings(member_id,generation)
  ) STRICT;
`;

export function memberKnowledgeGrantStore(db,transaction) {
  const enabled = db.prepare(`
    SELECT g.grant_id AS identity FROM member_knowledge_grants g
    JOIN vika_bindings b ON b.member_id=g.member_id AND b.generation=g.generation AND b.binding_key=g.binding_key
    JOIN team_members m ON m.space_id=g.space_id AND m.id=g.member_id
    WHERE g.space_id=? AND g.member_id=? AND g.generation=? AND g.binding_key=? AND g.knowledge_scope=?
      AND b.state='pending_verification' AND m.role=?`);
  const activeOwnerBinding = db.prepare(`
    SELECT 1 FROM spaces s JOIN team_members m ON m.space_id=s.id JOIN vika_bindings b ON b.member_id=m.id
    WHERE s.id=? AND s.owner_id=? AND m.id=? AND m.role=? AND b.generation=? AND b.binding_key=?
    AND b.state='pending_verification'`);
  const save = db.prepare(`
    INSERT INTO member_knowledge_grants
      (space_id,member_id,generation,binding_key,knowledge_scope,granted_at,grant_id) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(space_id,member_id) DO UPDATE SET generation=excluded.generation,binding_key=excluded.binding_key,
      knowledge_scope=excluded.knowledge_scope,granted_at=excluded.granted_at,grant_id=excluded.grant_id`);
  const drop = db.prepare("DELETE FROM member_knowledge_grants WHERE space_id=? AND member_id=?");
  return {
    memberKnowledgeGrantIdentity({spaceId,memberId,generation,bindingKey,role},scope) {
      return enabled.get(spaceId,memberId,generation,bindingKey,scope,role)?.identity ?? null;
    },
    setMemberKnowledgeGrant(principal,{spaceId,memberId,generation,bindingKey,role},scope,allowed,now) {
      if (principal.spaceId !== spaceId || typeof allowed !== "boolean") return false;
      return transaction(()=>{
        if (!activeOwnerBinding.get(spaceId,principal.accountId,memberId,role,generation,bindingKey)) return false;
        if (allowed) {
          if (!enabled.get(spaceId,memberId,generation,bindingKey,scope,role)) {
            save.run(spaceId,memberId,generation,bindingKey,scope,now,randomUUID());
          }
        } else drop.run(spaceId,memberId);
        return true;
      });
    }
  };
}
