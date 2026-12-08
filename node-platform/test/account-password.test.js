import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { passwordRecord, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { openStore } from "../src/store.js";

const oldPassword = "fixture-owner-old";
const newPassword = "fixture-owner-new";

async function listen(store) {
  const server = createPlatformServer(store);
  await once(server.listen(0, "127.0.0.1"), "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const request = (path, { cookie, body, origin = base } = {}) => fetch(base + path, {
    redirect: "manual", method: body ? "POST" : "GET",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { Origin: origin } : {}) },
    body: body ? new URLSearchParams(body) : undefined
  });
  return {
    request,
    login: (username, password) => request("/login", { body: { username, password } }),
    close: () => new Promise(resolve => server.close(resolve))
  };
}

function session(response) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/space");
  return response.headers.get("set-cookie").split(";", 1)[0];
}

test("changing one's password invalidates both sessions and survives restart without affecting another owner", async t => {
  const path = mkdtempSync(join(tmpdir(), "dep-password-fixture-"));
  const file = join(path, "users.sqlite");
  let store = openStore(file), app = await listen(store);
  t.after(async () => { await app.close(); store.close(); rmSync(path, { recursive: true, force: true }); });
  assert.ok(store.createAccount("fixture.owner", "Owner", await passwordRecord(oldPassword)));
  assert.ok(store.createAccount("fixture.other", "Other", await passwordRecord(oldPassword)));
  const first = session(await app.login("fixture.owner", oldPassword));
  const second = session(await app.login("fixture.owner", oldPassword));
  const foreign = session(await app.login("fixture.other", oldPassword));
  const change = { currentPassword: oldPassword, newPassword, confirmPassword: newPassword };
  const send = (body, cookie = first, origin) => app.request("/account/password", { body, cookie, origin });
  assert.equal((await app.request("/account/password")).headers.get("location"), "/login");
  assert.equal((await app.request("/account/password", { cookie: first })).status, 200);
  assert.equal((await send(change, first, "https://fixture.invalid")).status, 403);
  assert.equal((await send({ ...change, accountId: "2" })).status, 400);
  assert.equal((await send({ ...change, confirmPassword: "does-not-match" })).status, 400);
  const error = await send({ ...change, currentPassword: "wrong-fixture-value" });
  assert.equal(error.status, 400);
  const html = await error.text();
  assert.match(html, /当前密码不正确/);
  assert.doesNotMatch(html, /wrong-fixture-value|fixture-owner-new/);
  assert.equal((await app.request("/api/session", { cookie: first })).status, 200);
  const result = await send(change);
  assert.equal(result.status, 303);
  assert.equal(result.headers.get("location"), "/login");
  assert.match(result.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await send(change, second)).headers.get("location"), "/login");
  for (const cookie of [first, second]) assert.equal((await app.request("/api/session", { cookie })).status, 401);
  assert.equal((await app.request("/api/session", { cookie: foreign })).status, 200);
  assert.equal((await app.login("fixture.owner", oldPassword)).status, 401);
  await app.close();
  store.close();
  store = openStore(file);
  app = await listen(store);
  session(await app.login("fixture.owner", newPassword));
  session(await app.login("fixture.other", oldPassword));
});

test("login based on a previous password snapshot cannot revive a revoked session", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const recordNew = await passwordRecord(newPassword);
  assert.ok(store.createAccount("fixture.owner", "Owner", await passwordRecord(oldPassword)));
  let staleDigest, changeNow = false;
  const app = await listen({ ...store, accountCredentials(username) {
    const current = store.accountCredentials(username);
    if (changeNow) {
      changeNow = false;
      assert.equal(store.changePassword(current, staleDigest, recordNew, Date.now()), true);
    }
    return current;
  } });
  t.after(() => app.close());
  const original = session(await app.login("fixture.owner", oldPassword));
  staleDigest = tokenDigest(original.split("=", 2)[1]);
  changeNow = true;
  const stale = await app.login("fixture.owner", oldPassword);
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get("set-cookie"), null);
  session(await app.login("fixture.owner", newPassword));
});

test("a revoked session during password verification cannot claim it changed the password", async t => {
  const store = openStore(":memory:");
  assert.ok(store.createAccount("fixture.owner", "Owner", await passwordRecord(oldPassword)));
  const app = await listen({ ...store, changePassword(account, digest, record, now) {
    store.revokeSession(digest);
    return store.changePassword(account, digest, record, now);
  } });
  t.after(async () => { await app.close(); store.close(); });
  const original = session(await app.login("fixture.owner", oldPassword));
  const aborted = await app.request("/account/password", {
    cookie: original, body: { currentPassword: oldPassword, newPassword, confirmPassword: newPassword }
  });
  assert.equal(aborted.status, 409);
  assert.match(aborted.headers.get("set-cookie"), /Max-Age=0/);
  const text = await aborted.text();
  assert.match(text, /本次未修改密码/);
  assert.doesNotMatch(text, /fixture-owner-new|fixture-owner-old/);
  assert.equal((await app.login("fixture.owner", newPassword)).status, 401);
  session(await app.login("fixture.owner", oldPassword));
});
