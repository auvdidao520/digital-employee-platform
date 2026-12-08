// Verifies the native activity format emitted by Vika CodexAgent at 7143a7ea.
// This does not invoke a tool, run shell input, or assert model authorization.
const eventKeyPattern = /^codex:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+):(agent\.[a-z_]+):\d+$/;
const safePosixPath = /^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;

export function codexAttachmentReadCommand(path) {
  // The trial instance uses a controlled Linux path. Never interpret arbitrary
  // audit command strings as shell or treat a different command as a read.
  if (typeof path !== "string" || !safePosixPath.test(path) || /(?:^|\/)\.\.?(?:\/|$)/.test(path)) return null;
  return "cat -- " + path;
}

function matchesReadCommand(input, expected) {
  return input === expected || ["/bin", "/usr/bin"].some(bin =>
    ["bash", "sh", "zsh"].some(shell => input === bin + "/" + shell + " -lc '" + expected + "'"));
}

export function hasPinnedCodexSelection(db, model) {
  // Read only these non-secret pinned state fields; a missing/ambiguous
  // selection is a blocker, not permission to try whichever model is active.
  const rows = db.prepare(`SELECT key, value FROM meta
    WHERE key IN ('active_runtime', 'setting:codex_model', 'setting:codex_effort')`).all();
  const values = new Map(rows.map(row => [row.key, row.value]));
  return values.get("active_runtime") === "codex" && values.get("setting:codex_model") === model &&
    values.get("setting:codex_effort") === "medium";
}

export function codexAttachmentTrace(rows, { inbound, path, expectedText, marker, model }) {
  const command = codexAttachmentReadCommand(path);
  if (!command || typeof expectedText !== "string" || typeof marker !== "string" || !marker ||
      !expectedText.split("\n").includes(marker)) return null;
  const onlyThisInput = row => Array.isArray(row.detail.inboundSeqs) && row.detail.inboundSeqs.length === 1 && row.detail.inboundSeqs[0] === inbound.seq;
  const byTurn = new Map();
  for (const row of rows) {
    const key = eventKeyPattern.exec(row.eventKey);
    if (!key || key[1] === "na" || key[2] === "na" || key[2] !== row.turnId ||
        key[3] !== row.kind || row.detail.runtime !== "codex") continue;
    const composite = key[1] + ":" + key[2];
    const turn = byTurn.get(composite) ?? [];
    turn.push(row);
    byTurn.set(composite, turn);
  }
  for (const turn of byTurn.values()) {
    const starts = turn.filter(row => row.kind === "agent.turn_started");
    const ends = turn.filter(row => row.kind === "agent.turn_completed");
    if (starts.length !== 1 || ends.length !== 1) continue;
    const [start] = starts, [end] = ends;
    if (!onlyThisInput(start) || !onlyThisInput(end) || end.status !== "completed" ||
        !Number.isFinite(end.detail.outputTokens) || end.detail.outputTokens <= 0 ||
        start.detail.model !== model || start.detail.effort !== "medium" || start.id >= end.id) continue;
    const span = turn.filter(row => row.id > start.id && row.id < end.id);
    const calls = span.filter(row => row.kind === "agent.tool_called" && row.status === "RUNNING" &&
      typeof row.detail.toolId === "string" && row.detail.toolId);
    const succeeded = call => span.find(row => row.id > call.id && row.kind === "agent.tool" &&
      row.status === "COMPLETED" && row.detail.toolStatus === "completed" && onlyThisInput(row) &&
      row.detail.toolId === call.detail.toolId && row.detail.itemType === call.detail.itemType &&
      row.detail.toolName === call.detail.toolName && row.detail.toolServer === call.detail.toolServer);
    for (const media of calls.filter(call => call.detail.itemType === "mcpToolCall" &&
        call.detail.toolServer === "personal_agent" && call.detail.toolName === "get_message_media")) {
      let input;
      try { input = JSON.parse(media.detail.input); } catch { continue; }
      if (input?.message_id !== inbound.messageId) continue;
      const mediaDone = succeeded(media);
      if (!mediaDone || typeof mediaDone.detail.output !== "string" ||
          !mediaDone.detail.output.startsWith("Attachments of message_id=" + inbound.messageId + " saved locally;") ||
          !mediaDone.detail.output.split("\n").some(line =>
            line.startsWith("- file ") && line.endsWith(": " + path))) continue;
      for (const read of calls.filter(call => call.id > mediaDone.id &&
          call.detail.itemType === "commandExecution" && matchesReadCommand(call.detail.input, command))) {
        const readDone = succeeded(read);
        if (!readDone || readDone.detail.exitCode !== 0 ||
            !matchesReadCommand(readDone.detail.input, command) || readDone.detail.output !== expectedText.trim()) continue;
        const quote = span.find(row => row.id > readDone.id && row.kind === "agent.note" && onlyThisInput(row) &&
          typeof row.summary === "string" && row.summary.includes(marker));
        if (quote) return {
          inboundSeq: inbound.seq, mediaCallActivityId: media.id, mediaResultActivityId: mediaDone.id,
          readCallActivityId: read.id, readResultActivityId: readDone.id, leaderQuoteActivityId: quote.id,
          leaderTurnActivityId: end.id
        };
      }
    }
  }
  return null;
}
