export function leaderSummaryStore(db, transaction) {
  const leaders = db.prepare(`
    SELECT m.id,m.name 
    FROM team_members m
    WHERE m.space_id=? AND m.role='leader'
  `);
  const evidence = db.prepare(`
    SELECT m.id,m.name,
      SUM(CASE WHEN d.intent_id IS NOT NULL AND a.intent_id IS NULL THEN 1 ELSE 0 END) AS unconfirmed,
      SUM(CASE WHEN a.intent_id IS NOT NULL AND r.intent_id IS NULL AND o.intent_id IS NULL THEN 1 ELSE 0 END) AS awaitingReport,
      COUNT(r.intent_id) AS reports,
      SUM(CASE WHEN o.intent_id IS NOT NULL AND r.intent_id IS NULL THEN 1 ELSE 0 END) AS endedWithoutReport,
      SUM(CASE WHEN v.decision='accepted' THEN 1 ELSE 0 END) AS ownerAccepted,
      SUM(CASE WHEN v.decision='returned' THEN 1 ELSE 0 END) AS ownerReturned
    FROM team_members m
    LEFT JOIN dispatch_intents i ON i.member_id=m.id AND i.space_id=m.space_id
    LEFT JOIN dispatch_destinations d ON d.intent_id=i.id
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=a.intent_id
    LEFT JOIN task_owner_reviews v ON v.intent_id=r.intent_id
    LEFT JOIN dispatch_terminal_observations o ON o.intent_id=a.intent_id
    WHERE m.space_id=? AND m.role='employee'
    GROUP BY m.id ORDER BY m.id
  `);
  return spaceId => transaction(() => {
    const leader = leaders.get(spaceId);
    if (!leader) return null;
    const employees = evidence.all(spaceId);
    const keys = ["unconfirmed","awaitingReport","reports","endedWithoutReport","ownerAccepted","ownerReturned"];
    const counts = Object.fromEntries(keys.map(key=>[key,0]));
    for (const employee of employees) {
      for (const key of keys) counts[key]+=employee[key];
    }
    const hasProgress = Boolean(counts.unconfirmed || counts.awaitingReport || counts.reports || counts.endedWithoutReport);
    return {
      leader, employees, counts, hasProgress, tasksPath:"/tasks",
      partial:Boolean(counts.reports && (counts.unconfirmed || counts.awaitingReport || counts.endedWithoutReport))
    };
  },"read");
}
