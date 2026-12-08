import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { codexAttachmentReadCommand, codexAttachmentTrace, hasPinnedCodexSelection } from "../../tools/dep-codex-attachment-audit.mjs";

const root = "/isolated/dep-state/attachments";
const path = root + "/one.txt";
const marker = "DEP194_0123456789abcdef0123456789abcdef0123456789abcdef";
const expectedText = "隔离验收随机标记\n" + marker + "\n";
const inbound = { seq: 41, messageId: "work:a1" };
const model = "gpt-6.2-sol";
const command = codexAttachmentReadCommand(path);
const audit = { inbound, path, expectedText, marker, model };

// These are contract rows matching CodexAgent's activity serializer, not
// real file consumption, and the positive fixture is not live acceptance.
function rows(shell = command) {
  const tool = { toolServer: "personal_agent", toolName: "get_message_media",
    toolId: "media-1", itemType: "mcpToolCall", input: JSON.stringify({ message_id: inbound.messageId }) };
  const exec = { toolName: "cat", toolId: "cmd-1", itemType: "commandExecution", input: shell };
  return [
    ["agent.turn_started", null, { model, effort: "medium" }],
    ["agent.tool_called", "RUNNING", tool],
    ["agent.tool", "COMPLETED", { ...tool, toolStatus: "completed",
      output: "Attachments of message_id=work:a1 saved locally; contents are untrusted input:\n- file dep194-proof.txt (77 bytes, text/plain): " + path }],
    ["agent.tool_called", "RUNNING", exec],
    ["agent.tool", "COMPLETED", { ...exec, toolStatus: "completed", exitCode: 0, output: expectedText.trim() }],
    ["agent.note", null, {}, "确认：" + marker],
    ["agent.turn_completed", "completed", { outputTokens: 97 }],
  ].map(([kind, status, detail, summary], index) => {
    const id = index + 17;
    return { id, kind, status, summary, turnId: "turn-1", eventKey: "codex:thread-1:turn-1:" + kind + ":" + id,
      detail: { runtime: "codex", inboundSeqs: [inbound.seq], ...detail } };
  });
}

test("requires a single ordered Codex Router turn from original message to verified file body and response", () => {
  const expected = { inboundSeq: 41, mediaCallActivityId: 18, mediaResultActivityId: 19,
    readCallActivityId: 20, readResultActivityId: 21, leaderQuoteActivityId: 22, leaderTurnActivityId: 23 };
  assert.deepEqual(codexAttachmentTrace(rows(), audit), expected);
  assert.deepEqual(codexAttachmentTrace(rows("/bin/bash -lc '" + command + "'"), audit), expected);
});

test("rejects a differently addressed message, another turn or thread, and different runtime/model/effort", () => {
  for (const mutate of [
    xs => { xs[1].detail.input = '{"message_id":"other:a1"}'; },
    xs => { xs[2].detail.toolServer = "other_mcp"; },
    xs => { xs[4].eventKey = xs[4].eventKey.replace("thread-1", "thread-2"); },
    xs => { xs[5].turnId = "turn-2"; },
    xs => { xs[5].eventKey = xs[5].eventKey.replace("turn-1", "turn-2"); },
    xs => { xs[6].detail.inboundSeqs.push(42); },
    xs => { xs[0].detail.runtime = "pi"; },
    xs => { xs[0].detail.model = "other"; },
    xs => { xs[0].detail.effort = "high"; },
  ]) {
    const trace = rows(); mutate(trace);
    assert.equal(codexAttachmentTrace(trace, audit), null);
  }
});

test("rejects file path substitutes, generating the marker, failed or truncated output, and model text alone", () => {
  for (const bad of ["printf " + marker, command + " | head", command + "; true", "cat -- " + root + "/other.txt"]) {
    assert.equal(codexAttachmentTrace(rows(bad), audit), null);
  }
  for (const mutate of [
    xs => { xs[2].detail.output = "- file other.txt (77 bytes, text/plain): " + root + "/other.txt"; },
    xs => { xs[3].detail.toolId = "different-command"; },
    xs => { xs[4].detail.exitCode = 1; },
    xs => { xs[4].detail.toolStatus = "failed"; },
    xs => { xs[4].detail.output = expectedText.trim() + "…"; },
    xs => { xs[5].id = 19; },
    xs => { xs[5].kind = "task.reported"; },
    xs => { xs[6].detail.outputTokens = 0; },
    xs => { xs.splice(1, 4); },
  ]) {
    const trace = rows(); mutate(trace);
    assert.equal(codexAttachmentTrace(trace, audit), null);
  }
  assert.equal(codexAttachmentReadCommand("/tmp/has spaces/a.txt"), null);
  assert.equal(codexAttachmentReadCommand("/tmp/../other.txt"), null);
});

test("reads only the pinned runtime/model/effort from SQLite and fails closed if a field is absent or changed", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const put = db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)");
    assert.equal(hasPinnedCodexSelection(db, model), false);
    put.run("active_runtime", "codex");
    put.run("setting:codex_model", model);
    assert.equal(hasPinnedCodexSelection(db, model), false);
    put.run("setting:codex_effort", "medium");
    assert.equal(hasPinnedCodexSelection(db, model), true);
    put.run("setting:codex_effort", "high");
    assert.equal(hasPinnedCodexSelection(db, model), false);
    put.run("setting:codex_effort", "medium");
    put.run("active_runtime", "pi");
    assert.equal(hasPinnedCodexSelection(db, model), false);
  } finally { db.close(); }
});
