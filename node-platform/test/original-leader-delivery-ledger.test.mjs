import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { originalLeaderDeliveryLedger, originalLeaderDeliveryMigration } from "../src/original-leader-delivery-ledger.mjs";
import { parseTextAttachment } from "../../tools/dep-connector-poc/text-attachment.mjs";

test("真实 SQLite 在重启后沿用同一请求和领导绑定，不接受换件或换收件人", t => {
  const folder = mkdtempSync(join(tmpdir(),"dep-original-leader-"));
  t.after(() => rmSync(folder,{recursive:true,force:true}));
  const file = join(folder,"private.sqlite");
  const a = { accountId: 4, spaceId: 6, memberId: 3, generation: 1, bindingKey: "demo-leader", expectedBinding: randomUUID(), port: 21001 };
  const attachment = parseTextAttachment({name:"样本.txt",content:Buffer.from("隔离文件").toString("base64")});
  const message = { requestId: randomUUID(), text:"分析附件", attachmentId:randomUUID(), attachment };
  const first = new DatabaseSync(file);
  let original;
  try {
    first.exec(originalLeaderDeliveryMigration);
    const ledger = originalLeaderDeliveryLedger(first);
    original = ledger.reserve(a,message);
    assert.equal(original.state,"reserved");
    assert.deepEqual(ledger.reserve(a,message),original);
  } finally { first.close(); }
  const second = new DatabaseSync(file);
  try {
    const ledger = originalLeaderDeliveryLedger(second);
    assert.deepEqual(ledger.reserve(a,message),original);
    assert.deepEqual(ledger.find(a, message.requestId), original);
    assert.equal(ledger.find({ ...a, port: 21002 }, message.requestId), null);
    assert.equal(ledger.reserve({ ...a, port: 21002 }, message).state, "request-conflict");
    assert.equal(ledger.reserve({ ...a, generation: 2 }, message).state, "request-conflict");
    assert.equal(ledger.reserve({ ...a, generation: 2, expectedBinding: randomUUID() }, message).state, "request-conflict");
    assert.equal(ledger.reserve({ ...a, expectedBinding: randomUUID() },message).state,"request-conflict");
    assert.equal(ledger.reserve(a,{ ...message, attachment:{ ...attachment, name:"另一份.txt" } }).state,"request-conflict");
    assert.equal(ledger.reserve(a,{ ...message, attachmentId:randomUUID() }).state,"request-conflict");
    const b = { ...a, accountId: 5, spaceId: 7 };
    assert.equal(ledger.markQueued(b,message.requestId,original.key),false);
    assert.equal(ledger.find(b, message.requestId), null);
    assert.equal(ledger.reserve(b, message).state, "leader-unavailable");
    assert.notEqual(ledger.reserve({ ...b, expectedBinding: randomUUID() }, message).key, original.key);
    assert.equal(ledger.markQueued(a,message.requestId,original.key),true);
    assert.deepEqual(ledger.reserve(a,message),{state:"queued",key:original.key});
  } finally { second.close(); }
});
