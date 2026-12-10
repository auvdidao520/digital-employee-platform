import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { passwordRecord } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";

test("legacy application cannot substitute legacy cookies or identity metadata for real Node login", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dep-original-session-"));
  const store = openStore(join(dir, "platform.sqlite"));
  const server = createPlatformServer(store);
  try {
    const owners = [
      { username: "original.owner-a", password: randomBytes(18).toString("hex") },
      { username: "original.owner-b", password: randomBytes(18).toString("hex") }
    ];
    for (const owner of owners) {
      assert.ok(store.createAccount(owner.username, owner.username, await passwordRecord(owner.password)));
    }
    await once(server.listen(0, "127.0.0.1"), "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    const http = (path, options = {}) => fetch(base + path, { redirect: "manual", ...options });
    async function login(owner) {
      const response = await http("/login", {
        method: "POST", headers: { Origin: base }, body: new URLSearchParams(owner)
      });
      assert.equal(response.status, 303);
      const value = response.headers.get("set-cookie").split(";")[0];
      assert.match(value, /^dep_node_session_\d+=[\w-]{43}$/);
      return value;
    }
    const headersForA = { Cookie: await login(owners[0]) };
    const headersForB = { Cookie: await login(owners[1]) };
    const [accountA, accountB, spaceA, spaceB] = await Promise.all([
      http("/api/session", { headers: headersForA }), http("/api/session", { headers: headersForB }),
      http("/api/space", { headers: headersForA }), http("/api/space", { headers: headersForB })
    ].map(async pending => {
      const response = await pending;
      assert.equal(response.status, 200);
      return response.json();
    }));
    assert.equal(accountA.username, owners[0].username);
    assert.equal(accountB.username, owners[1].username);
    assert.notEqual(accountA.accountId, accountB.accountId);
    assert.notEqual(spaceA.id, spaceB.id);

    const metadata = { "X-User-Id": String(accountB.accountId), "X-Forwarded-User": accountB.username };
    const legacyCookie = "JSESSIONID=" + randomBytes(18).toString("hex");
    assert.equal((await http("/api/session", { headers: { Cookie: legacyCookie, ...metadata } })).status, 401);
    const result = await http("/api/session", {
      headers: { Cookie: headersForA.Cookie + "; " + legacyCookie, ...metadata }
    });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), accountA);

    assert.equal((await http("/logout", { method: "POST", headers: { ...headersForA, Origin: base } })).status, 303);
    assert.equal((await http("/api/session", { headers: headersForA })).status, 401);
    assert.equal((await http("/api/session", { headers: headersForB })).status, 200);
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
