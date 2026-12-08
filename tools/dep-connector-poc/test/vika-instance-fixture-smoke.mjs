import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withVikaFixture } from "./vika-instance-fixture.mjs";

assert.ok(process.argv[2], "Pass the pinned upstream superagent checkout");
let root, injected = false;
try {
  await withVikaFixture(resolve(process.argv[2]), async ({ root: temporary, instance }) => {
    root = temporary;
    const a = await instance("alpha"), b = await instance("bravo");
    const databases = await Promise.all([a, b].map(x => stat(join(x.dataDir, "superagent.sqlite3"), { bigint: true })));
    const inode = x => `${x.dev}:${x.ino}`;
    assert.notEqual(inode(databases[0]), inode(databases[1]));
    assert.notEqual(a.binding, b.binding);
    await b.stopDaemon();
    assert.equal((await b.health()).status, 503);
    assert.equal((await a.health()).status, 200);
    injected = true;
    throw Error("fixture-check-cleanup");
  });
  assert.fail("Expected the injected failure");
} catch (error) {
  if (!injected || error.message !== "fixture-check-cleanup") throw error;
}
await assert.rejects(stat(root), { code: "ENOENT" });
console.log("Two isolated native SQLite files and bridges; independent stop and cleanup passed.");
