import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { originalUploadStore } from "../src/original-upload.mjs";

test("普通附件真实落盘，重启后字节不变，并且只能由上传者取回", t => {
  const dir = mkdtempSync(join(tmpdir(), "original-upload-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const file = join(dir, "attachments.sqlite");
  const owner = { accountId: 1, spaceId: 3 };
  const bytes = Buffer.from([0, 224, 255, 180, 90, 0]);
  const written = new DatabaseSync(file);
  let saved;
  try {
    const store = originalUploadStore(written);
    saved = store.save(owner, "测试附件.bin", bytes);
    assert.equal(saved.size, bytes.length);
    for (const name of ["../private.txt", "bad\\test.txt", "x\r.txt", "", "."]) {
      assert.throws(() => store.save(owner, name, bytes), TypeError);
    }
    assert.throws(() => store.save(owner, "empty.txt", Buffer.alloc(0)), TypeError);
    assert.throws(() => store.save(owner, "over.bin", Buffer.alloc(5 * 1024 * 1024 + 1)), TypeError);
    assert.equal(written.prepare("SELECT count(*) AS count FROM original_uploads").get().count, 1);
  } finally { written.close(); }
  const reopened = new DatabaseSync(file);
  try {
    const store = originalUploadStore(reopened);
    const received = store.read(owner, saved.id);
    assert.equal(received.filename, "测试附件.bin");
    assert.deepEqual(Buffer.from(received.content), bytes);
    assert.equal(store.read({ accountId: 2, spaceId: 3 }, saved.id), null);
    assert.equal(store.read({ accountId: 1, spaceId: 4 }, saved.id), null);
    assert.equal(store.read(null, saved.id), null);
  } finally { reopened.close(); }
});

test("真实 SQLite 容量限制跨重启保留，容量不足整单拒绝；不改其他数据库", t => {
  const dir = mkdtempSync(join(tmpdir(),"original-upload-quota-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"only-attachments.sqlite");
  const foreign = new DatabaseSync(join(dir,"foreign.sqlite"));
  try {
    foreign.exec("CREATE TABLE retained(value TEXT); INSERT INTO retained VALUES ('keep')");
    assert.throws(() => originalUploadStore(foreign), /dedicated/);
    assert.equal(foreign.prepare("PRAGMA application_id").get().application_id,0);
    assert.deepEqual(foreign.prepare("SELECT name FROM sqlite_schema").all().map(x=>x.name),["retained"]);
  } finally { foreign.close(); }
  const limits={ownerFiles:3,totalFiles:4,ownerBytes:4,totalBytes:6};
  const ownerA={accountId:1,spaceId:1},ownerB={accountId:2,spaceId:2};
  let db=new DatabaseSync(file),key;
  try {
    const store=originalUploadStore(db,limits);
    key=store.save(ownerA,"keep.bin",Buffer.alloc(4)).id;
  } finally { db.close(); }
  db=new DatabaseSync(file);
  try {
    const store=originalUploadStore(db,limits);
    assert.throws(()=>store.save(ownerA,"over.bin",Buffer.alloc(1)),/capacity/);
    assert.throws(()=>store.save(ownerB,"over.bin",Buffer.alloc(3)),/capacity/);
    assert.ok(store.save(ownerB,"fits.bin",Buffer.alloc(2)).id);
    assert.equal(store.read(ownerA,key).content.length,4);
    assert.equal(db.prepare("SELECT count(*) AS n FROM original_uploads").get().n,2);
  } finally { db.close(); }
});
