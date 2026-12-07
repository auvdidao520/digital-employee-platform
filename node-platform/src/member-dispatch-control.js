import { advanceAfterEmployeePause } from "./daily-schedules.js";

export const memberDispatchControlMigration = `
  CREATE TABLE member_dispatch_pauses (
    space_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    generation INTEGER NOT NULL,
    paused_at INTEGER NOT NULL,
    PRIMARY KEY(space_id,member_id,generation),
    FOREIGN KEY(space_id,member_id) REFERENCES team_members(space_id,id),
    FOREIGN KEY(member_id,generation) REFERENCES vika_bindings(member_id,generation)
  ) STRICT;
`;

// Present availability separately from the instance generation and proof.
// Pausing performs no work-order cancellation and does not hide prior evidence.
export function dispatchPauseLookup(db) {
  const find=db.prepare("SELECT 1 FROM member_dispatch_pauses WHERE space_id=? AND member_id=? AND generation=?");
  return (spaceId,memberId,generation)=>Boolean(find.get(spaceId,memberId,generation));
}

export function memberDispatchControlStore(db,transaction) {
  const active=db.prepare(`SELECT 1 FROM spaces s JOIN team_members m ON m.space_id=s.id
    JOIN vika_bindings b ON b.member_id=m.id WHERE s.id=? AND s.owner_id=? AND m.id=? AND m.role='employee'
    AND b.generation=? AND b.state='pending_verification'`);
  const insert=db.prepare("INSERT OR IGNORE INTO member_dispatch_pauses VALUES(?,?,?,?)");
  const remove=db.prepare("DELETE FROM member_dispatch_pauses WHERE space_id=? AND member_id=? AND generation=?");
  const missed=advanceAfterEmployeePause(db);
  return {
    setMemberDispatchPaused(principal,memberId,generation,paused,now) {
      return transaction(()=>{
        const {spaceId,accountId}=principal;
        if(!active.get(spaceId,accountId,memberId,generation))return false;
        if(paused)insert.run(spaceId,memberId,generation,now);
        else if(remove.run(spaceId,memberId,generation).changes) missed(spaceId,memberId,generation,now);
        return true;
      });
    }
  };
}
