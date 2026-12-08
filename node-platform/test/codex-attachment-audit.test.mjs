import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { codexAttachmentReadCommand, codexAttachmentTrace } from "../../tools/dep-codex-attachment-audit.mjs";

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

test("rejects every turn with an additional OS command, even when cat and the response match", () => {
  const trace = rows();
  const [ , , , read, readDone] = trace;
  trace.push({ ...read, id: 24, eventKey: "codex:thread-1:turn-1:agent.tool_called:24",
    detail: { ...read.detail, input: "pwd", toolId: "extra-1" } });
  assert.equal(codexAttachmentTrace(trace, audit), null);
  trace.push({ ...readDone, id: 25, eventKey: "codex:thread-1:turn-1:agent.tool:25",
    detail: { ...readDone.detail, input: "pwd", toolId: "extra-1", output: "/isolated" } });
  assert.equal(codexAttachmentTrace(trace, audit), null);
});

test("any live approval argument is rejected before reading credentials or starting services", () => {
  const root = mkdtempSync(join(tmpdir(), "dep-live-read-blocked-"));
  try {
    const script = fileURLToPath(new URL("../../tools/dep-original-leader-real-read.mjs", import.meta.url));
    const approval = join(root, "approval.json");
    for (const runtime of [undefined, "codex", "pi"]) {
      writeFileSync(approval, JSON.stringify({
        scope: "dep194-isolated-real-leader", approvalRef: "isolated-offline-unit",
        runtime, model: "gpt-6.2-sol", port: 19898, token: "x".repeat(64),
        expectedBinding: "4a132091-abcd-43b1-b293-ffffffffffff",
        nativeDb: join(root, "superagent.sqlite3")
      }), { mode: 0o600 });
      checkBlocked(approval);
    }
    // A missing file still yields the same guard, rather than an I/O error.
    checkBlocked(join(root, "does-not-exist.json"));

    function checkBlocked(file) {
      const child = spawnSync(process.execPath, [script, join(root, "tomcat"), join(root, "app.war"), file],
        { encoding: "utf8", timeout: 5000 });
      assert.ifError(child.error);
      assert.equal(child.status, 2);
      const lines = child.stdout.trim().split("\n");
      assert.equal(lines.length, 1);
      const output = JSON.parse(lines[0]);
      assert.equal(output.stage, "blocked");
      assert.equal(output.at, "setup-or-cleanup");
      assert.match(output.reason, /不读取授权文件也不执行投递/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
