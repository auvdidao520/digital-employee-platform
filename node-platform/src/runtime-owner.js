// A host manifest lists only current instances. Retain the first immutable
// work-order binding evidence as a deny rule when a manifest is replaced.
export const runtimeOwnerIndexMigration=`
  CREATE INDEX IF NOT EXISTS dispatch_destinations_marker_owner
    ON dispatch_destinations(bridge_binding COLLATE NOCASE,intent_id);
`;

export function runtimeOwnedByOtherBinding(db) {
  const match=db.prepare(`
    SELECT 1 FROM dispatch_destinations d JOIN dispatch_intents i ON i.id=d.intent_id
    WHERE d.bridge_binding=? COLLATE NOCASE
      AND (i.space_id<>? OR i.member_id<>? OR i.binding_generation<>?)
    LIMIT 1`);
  return (spaceId,memberId,generation,marker)=>Boolean(match.get(marker,spaceId,memberId,generation));
}
