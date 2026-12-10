import { validDispatchAnchor } from "./dispatch-state.js";
import { positiveSafeInteger } from "./vika-identifiers.js";

export function historyFilters(params) {
  if (params.size > 6) return null;
  for (const name of params.keys()) {
    if (!["state", "employee", "q", "from", "through", "cursor"].includes(name) || params.getAll(name).length !== 1) return null;
  }
  const state = params.get("state") || "current";
  const raw = params.get("employee") || "";
  const member = raw ? Number(raw) : null;
  const q = (params.get("q") ?? "").trim();
  const from = params.get("from") || "", through = params.get("through") || "";
  const cursor = params.get("cursor") || "";
  if ((state !== "current" && state !== "archived") || (raw && (!/^[1-9][0-9]*$/.test(raw) || !positiveSafeInteger(member))) ||
      q.length > 120 || /[\p{Cc}]/u.test(q) || (cursor && !validDispatchAnchor(cursor))) return null;
  function date(value) {
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const at = new Date(value + "T00:00:00.000Z");
    return !Number.isFinite(at.getTime()) || at.toISOString().slice(0, 10) !== value ? NaN : at.getTime();
  }
  const start = date(from), end = date(through);
  if (Number.isNaN(start) || Number.isNaN(end) || (start !== null && end !== null && start > end)) return null;
  return { state, member, q, from, through, cursor, start, before: end === null ? null : end + 86_400_000 };
}

export function historyQuery(filters) {
  const p = new URLSearchParams();
  if (filters.state !== "current") p.set("state", filters.state);
  if (filters.member !== null) p.set("employee", String(filters.member));
  for (const name of ["q","from","through","cursor"]) if (filters[name]) p.set(name, filters[name]);
  return p.toString();
}

export function historyHref(filters) {
  const query = historyQuery(filters);
  return "/conversations/history" + (query ? "?" + query : "");
}

export const conversationHistoryMigration = `
  ALTER TABLE dispatch_intents ADD COLUMN created_at INTEGER;
  CREATE TABLE conversation_archives (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_intents(id),
    archived_at INTEGER NOT NULL
  ) STRICT;
`;

// SQLite lower() only folds ASCII, so title matching folds in JS instead:
// NFC-normalize then Unicode-lowercase both sides; stored titles are untouched.
const foldTitle = value => value.normalize("NFC").toLowerCase();

export function conversationHistoryStore(db, transaction) {
  const employees = db.prepare("SELECT id,name FROM team_members WHERE space_id=? AND role='employee' ORDER BY id");
  const selector = db.prepare(`
    SELECT k.anchor,i.title,i.created_at AS createdAt,m.name AS employee,
      a.intent_id IS NOT NULL AS accepted, r.intent_id IS NOT NULL AS hasReport,
      c.archived_at AS archivedAt,v.decision,o.state AS terminalState
    FROM dispatch_intents i
    JOIN dispatch_public_anchors k ON k.intent_id=i.id
    JOIN team_members m ON m.id=i.member_id AND m.space_id=i.space_id
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_destinations d ON d.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=i.id
    LEFT JOIN task_owner_reviews v ON v.intent_id=r.intent_id
    LEFT JOIN conversation_archives c ON c.intent_id=i.id
    LEFT JOIN dispatch_terminal_observations o ON o.intent_id=a.intent_id
    WHERE i.space_id=? AND (a.intent_id IS NOT NULL OR d.intent_id IS NOT NULL)
      AND (c.intent_id IS NOT NULL)=?
      AND (? IS NULL OR i.member_id=?)
      AND (? IS NULL OR i.created_at>=?) AND (? IS NULL OR i.created_at<?)
      AND (? IS NULL OR i.id<?)
    ORDER BY i.id DESC
  `);
  const pageFrom = db.prepare(`
    SELECT i.id FROM dispatch_public_anchors k JOIN dispatch_intents i ON i.id=k.intent_id
    WHERE i.space_id=? AND k.anchor=?
  `);
  const lookup = db.prepare(`
    SELECT i.id,v.decision FROM dispatch_public_anchors k
    JOIN dispatch_intents i ON i.id=k.intent_id
    JOIN spaces s ON s.id=i.space_id AND s.owner_id=?
    LEFT JOIN task_owner_reviews v ON v.intent_id=i.id
    WHERE i.space_id=? AND k.anchor=?
  `);
  const archive = db.prepare("INSERT INTO conversation_archives VALUES (?,?) ON CONFLICT DO NOTHING");
  const restore = db.prepare("DELETE FROM conversation_archives WHERE intent_id=?");
  return {
    conversationHistoryForSpace(spaceId, filters) {
      return transaction(()=>{
        const roster=employees.all(spaceId);
        if(filters.member!==null && !roster.some(row=>row.id===filters.member)) return null;
        const beforeId=filters.cursor ? pageFrom.get(spaceId, filters.cursor)?.id : null;
        if(beforeId === undefined) return null;
        const foldedQuery=foldTitle(filters.q);
        const result=[];
        for(const row of selector.iterate(spaceId,Number(filters.state==="archived"),filters.member,filters.member,
          filters.start,filters.start,filters.before,filters.before,beforeId,beforeId)){
          if(!foldTitle(row.title).includes(foldedQuery)) continue;
          result.push(row);
          if(result.length>100) break;
        }
        const hasMore=result.length>100;
        if(hasMore)result.pop();
        return {roster,rows:result,nextCursor:hasMore ? result.at(-1).anchor : null};
      },"read");
    },
    setConversationArchive({ accountId,spaceId }, anchor, action, now) {
      if(action!=="archive" && action!=="restore") return "invalid";
      return transaction(()=>{
        const target=lookup.get(accountId,spaceId,anchor);
        if(!target)return "missing";
        if(action==="archive"){
          if(target.decision!=="accepted")return "not-ready";
          archive.run(target.id,now);
        }else restore.run(target.id);
        return "done";
      });
    }
  };
}
