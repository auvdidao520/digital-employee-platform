import { declaredArtifacts } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { deliveryArchiveCompleteLookup } from "./delivery-archive.js";
import { positiveSafeInteger,validBindingKey } from "./vika-identifiers.js";
import { dispatchPauseLookup } from "./member-dispatch-control.js";

// Host-only registry transition. A replacement is deliberately not active;
// its separate host proof and credential must match the new generation.
export function memberBindingRotateStore(db,transaction,{ownerSpace,audit}) {
  const active=db.prepare(`SELECT b.generation
    FROM team_members m JOIN vika_bindings b ON b.member_id=m.id
    WHERE m.space_id=? AND m.id=? AND m.role='employee' AND b.state='pending_verification'`);
  const existing=db.prepare("SELECT 1 FROM vika_bindings WHERE binding_key=?");
  const unresolved=db.prepare(`
    SELECT i.id FROM dispatch_intents i
    JOIN dispatch_destinations d ON d.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=i.id
    WHERE i.space_id=? AND i.member_id=? AND i.binding_generation=?
      AND (r.intent_id IS NULL
        OR EXISTS (SELECT 1 FROM dispatch_followups f WHERE f.intent_id=i.id AND f.state NOT IN ('result','ended','rejected')))
    LIMIT 1`);
  const publicationCandidates=db.prepare(`
    SELECT i.id,r.summary,r.draft FROM dispatch_intents i JOIN dispatch_results r ON r.intent_id=i.id
    WHERE i.space_id=? AND i.member_id=? AND i.binding_generation=?
      AND (instr(r.summary,'[[dep-output:')>0 OR instr(r.draft,'[[dep-output:')>0)`);
  const archived=deliveryArchiveCompleteLookup(db);
  function hasLivePublications(spaceId,memberId,generation) {
    for (const report of publicationCandidates.iterate(spaceId,memberId,generation)) {
      const files=declaredArtifacts(report);
      if (files.length && !archived(report.id,files)) return true;
    }
    return false;
  }
  const archive=db.prepare("UPDATE vika_bindings SET state='archived' WHERE member_id=? AND generation=? AND state='pending_verification'");
  const register=db.prepare("INSERT INTO vika_bindings(member_id,generation,binding_key,state) VALUES(?,?,?,'pending_verification')");
  const paused=dispatchPauseLookup(db);
  return {
    rotateEmployeeBinding(owner,memberId,expectedGeneration,nextBindingKey) {
      if(!positiveSafeInteger(memberId)||!positiveSafeInteger(expectedGeneration)||!validBindingKey(nextBindingKey))return {state:"invalid"};
      return transaction(()=>{
        const spaceId=ownerSpace(owner);
        if(spaceId===undefined)return {state:"missing"};
        const binding=active.get(spaceId,memberId);
        if(!binding||binding.generation!==expectedGeneration||!positiveSafeInteger(binding.generation+1))return {state:"stale"};
        if(!paused(spaceId,memberId,expectedGeneration))return {state:"must-pause"};
        if(unresolved.get(spaceId,memberId,expectedGeneration))return {state:"unresolved"};
        if(hasLivePublications(spaceId,memberId,expectedGeneration))return {state:"has-live-attachments"};
        if(existing.get(nextBindingKey))return {state:"binding-already-used"};
        const generation=binding.generation+1;
        if(archive.run(memberId,expectedGeneration).changes!==1) throw new Error("绑定变更，请重新核对");
        register.run(memberId,generation,nextBindingKey);
        audit.record("employee.bound",spaceId,{memberId});
        return {state:"pending_verification",generation};
      });
    }
  };
}
