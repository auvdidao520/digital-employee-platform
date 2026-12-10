import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/store.js";
import { originalUploadStore } from "../src/original-upload.mjs";
import { originalLeaderAttachment } from "../src/original-leader-attachment.mjs";

test("stored files cannot reach leader transport from a different owner or as raw client bytes", async t => {
  const db = new DatabaseSync(":memory:");
  const store = openStore(":memory:");
  t.after(() => { db.close(); store.close(); });
  const uploads = originalUploadStore(db);
  for (const suffix of ["a", "b"]) {
    const owner = "dept." + suffix;
    assert.equal(store.createAccount(owner, owner, {salt:Buffer.alloc(16),hash:Buffer.alloc(32)}), true);
    assert.equal(store.registerMember(owner, "leader", "Leader " + suffix, "leader-" + suffix), true);
  }
  const a = { accountId: 1, spaceId: 1 };
  const b = { accountId: 2, spaceId: 2 };
  const grants = new Map([a,b].map(owner => [owner.accountId, {
    ...store.leaderBindingForSpace(owner.spaceId), ...owner
  }]));
  let calls = 0;
  const service = originalLeaderAttachment({
    store, uploads, targetForPrincipal: owner => grants.get(owner.accountId),
    async deliver() { calls += 1; throw new Error("Transport must not be called for invalid input"); }
  });
  const owned = uploads.save(a, "测试.txt", Buffer.from("真正的 SQLite 文件内容"));
  const foreign = uploads.save(b, "他人.txt", Buffer.from("其他账号的文件"));
  const binary = uploads.save(a, "样本.pdf", Buffer.from("%PDF-test"));
  const tooLarge = uploads.save(a, "超限.txt", Buffer.alloc(4097, 65));
  const incorrectEncoding = uploads.save(a, "错误编码.txt", Buffer.from([255,0]));
  const input = { text: "核对附件", requestId: randomUUID(), attachmentId: owned.id };
  assert.equal(service.available(a), true);
  assert.equal(service.available({ ...a, spaceId: b.spaceId }), false);
  assert.equal((await service.submit({ ...a, accountId: 9 }, input)).status, 403);
  assert.equal((await service.submit(a, { ...input, memberId: 9 })).status, 400);
  assert.equal((await service.submit(a, { ...input, attachment: { name:"x.txt",content:"YQ==" } })).status, 400);
  assert.equal((await service.submit(a, { ...input, text: "  --test  " })).status, 400);
  for (const attachmentId of [foreign.id, randomUUID()]) {
    assert.deepEqual(await service.submit(a, { ...input, attachmentId }), { status:404, code:"attachment-not-found" });
  }
  for (const attachmentId of [binary.id, tooLarge.id, incorrectEncoding.id]) {
    assert.deepEqual(await service.submit(a, { ...input, attachmentId }), { status:422, code:"unsupported-leader-attachment" });
  }
  assert.equal(calls, 0);
});
