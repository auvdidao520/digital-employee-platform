export const terminalObservationLabels = new Map([
  ["handed-back", "原实例确认退回任务"],
  ["stopped", "原实例已确认停止"],
  ["ended-without-result", "原实例已结束，未给出成功报告"]
]);

export const triageFilters = new Map([
  ["all", "全部待处理"], ["unconfirmed", "接收未确认"],
  ["target-unavailable", "原实例不可用"], ["ended", "原实例已停止、退回或无结果"]
]);

export function triageHref(filter = "all") {
  return "/tasks/triage" + (filter === "all" ? "" : "?" + new URLSearchParams({ filter }));
}

export function observedTerminalState(state) {
  return terminalObservationLabels.has(state);
}

export const taskTriageMigration = `
  CREATE TABLE dispatch_terminal_observations (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_acceptances(intent_id),
    state TEXT NOT NULL CHECK (state IN ('handed-back', 'ended-without-result')),
    observed_at INTEGER NOT NULL
  ) STRICT;
`;

export const terminalStopMigration = `
  ALTER TABLE dispatch_terminal_observations RENAME TO prior_terminal_observations;
  CREATE TABLE dispatch_terminal_observations (
    intent_id INTEGER PRIMARY KEY REFERENCES dispatch_acceptances(intent_id),
    state TEXT NOT NULL CHECK (state IN ('handed-back', 'ended-without-result', 'stopped')),
    observed_at INTEGER NOT NULL
  ) STRICT;
  INSERT INTO dispatch_terminal_observations SELECT intent_id,state,observed_at FROM prior_terminal_observations;
  DROP TABLE prior_terminal_observations;
`;

export function taskTriageStore(db, transaction, findIntent) {
  const inspect = db.prepare(`
    SELECT k.anchor,i.title,m.name AS assignee,i.member_id AS memberId,i.binding_generation AS generation,
      b.binding_key AS activeBinding,p.bridge_port AS port,p.bridge_binding AS expectedBinding,
      a.intent_id IS NOT NULL AS accepted,o.state AS remoteState,o.observed_at AS observedAt
    FROM dispatch_intents i
    JOIN dispatch_public_anchors k ON k.intent_id=i.id
    JOIN team_members m ON m.id=i.member_id AND m.space_id=i.space_id
    LEFT JOIN dispatch_destinations p ON p.intent_id=i.id
    LEFT JOIN vika_bindings b ON b.member_id=m.id AND b.generation=i.binding_generation AND b.state='pending_verification'
    LEFT JOIN dispatch_acceptances a ON a.intent_id=i.id
    LEFT JOIN dispatch_results r ON r.intent_id=a.intent_id
    LEFT JOIN dispatch_terminal_observations o ON o.intent_id=a.intent_id
    WHERE i.space_id=? AND r.intent_id IS NULL AND (a.intent_id IS NOT NULL OR p.intent_id IS NOT NULL)
    ORDER BY i.id DESC
  `);
  const persist = db.prepare(`
    INSERT INTO dispatch_terminal_observations(intent_id,state,observed_at)
    SELECT i.id,?,? FROM dispatch_intents i
    JOIN dispatch_destinations p ON p.intent_id=i.id
    JOIN dispatch_acceptances a ON a.intent_id=i.id AND a.bridge_binding=p.bridge_binding
    JOIN vika_bindings b ON b.member_id=i.member_id AND b.generation=i.binding_generation AND b.state='pending_verification'
    WHERE i.space_id=? AND i.id=? AND i.binding_generation=? AND p.bridge_binding=?
    ON CONFLICT(intent_id) DO UPDATE SET state=excluded.state, observed_at=excluded.observed_at
    WHERE excluded.observed_at>=dispatch_terminal_observations.observed_at
  `);
  return {
    recordDispatchTerminalObservation(spaceId, attempt, state, timestamp, stillAllowed = () => true) {
      if (!observedTerminalState(state) || !Number.isSafeInteger(timestamp) || timestamp < 0 || timestamp > 8_640_000_000_000_000) return false;
      const { intentId, bindingGeneration, attemptKey, bridgeBinding } = attempt;
      return transaction(() => {
        if (!stillAllowed() || findIntent(spaceId,intentId)?.attemptKey !== attemptKey) return false;
        return persist.run(state,timestamp,spaceId,intentId,bindingGeneration,bridgeBinding).changes === 1;
      });
    },
    dispatchTriageForSpace(spaceId, filter, approvals) {
      const allowed = new Map(approvals.filter(row => row.spaceId===spaceId).map(row => [row.memberId,row]));
      const entries = [];
      let hasMore = false;
      for (const row of inspect.iterate(spaceId)) {
        const approval=allowed.get(row.memberId);
        const available=approval && approval.bindingKey===row.activeBinding && approval.generation===row.generation &&
          approval.port===row.port && approval.expectedBinding===row.expectedBinding;
        const state = row.remoteState ? "ended" : !available ? "target-unavailable" : !row.accepted ? "unconfirmed" : null;
        if (!state || (filter !== "all" && state !== filter)) continue;
        if (entries.length === 50) { hasMore=true; break; }
        entries.push({ anchor:row.anchor, title:row.title, assignee:row.assignee, accepted:Boolean(row.accepted),
          state, label:row.remoteState ? terminalObservationLabels.get(row.remoteState) : triageFilters.get(state), observedAt:row.observedAt });
      }
      return { entries, hasMore };
    }
  };
}
