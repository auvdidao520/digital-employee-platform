import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionCookieName, tokenDigest } from "../src/auth.js";
import { createPlatformServer } from "../src/server.js";
import { readKnowledgeAccess } from "../src/private-knowledge.js";

const fixtureKey = () => randomBytes(32).toString("hex");
const path = user => "viking://user/" + user + "/resources/digital-employee";

test("knowledge config rejects non-private files and accidental shared identity or key", async t => {
  const folder = await mkdtemp(join(tmpdir(), "dep-kb-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = join(folder, "knowledge.json");
  const alice = { spaceId: 1, account: "dep_fixture", user: "alice", apiKey: fixtureKey() };
  const bob = { spaceId: 2, account: "dep_fixture", user: "bob", apiKey: fixtureKey() };
  const config = { port: 12345, spaces: [alice, bob] };
  assert.equal(readKnowledgeAccess(undefined), null);
  await writeFile(store, JSON.stringify(config), { mode: 0o644 });
  assert.throws(() => readKnowledgeAccess(store), /授权配置无效/);
  await rm(store);
  await writeFile(store, JSON.stringify(config), { mode: 0o600 });
  assert.deepEqual(readKnowledgeAccess(store), config);
  for (const variation of [{ ...bob, user: "ALICE" }, { ...bob, apiKey: alice.apiKey },
    { ...alice, user: "other", apiKey: bob.apiKey }, { ...bob, user: "../alice" }]) {
    await writeFile(store, JSON.stringify({ ...config, spaces: [alice, variation] }));
    assert.throws(() => readKnowledgeAccess(store), /授权配置无效/);
  }
});

test("knowledge routes use only server-assigned user namespaces and hide data from unbound reviewers", async t => {
  const aliceKey = fixtureKey(), bobKey = fixtureKey();
  const keyToUser = new Map([[aliceKey, "alice"], [bobKey, "bob"]]);
  let role = "user", authMode = "api_key", accountId = "dep_fixture", serviceFailure = false, searchMode = "normal", apiCalls = 0, dataCalls = 0;
  const origin = upstream => "http://127.0.0.1:" + upstream.address().port;
  const listen = async server => {
    await once(server.listen(0, "127.0.0.1"), "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
  };
  const bridge = createServer(async (req, res) => {
    apiCalls++;
    const url = new URL(req.url, "http://localhost");
    const user = keyToUser.get(req.headers["x-api-key"]);
    const reply = (code, result) => res.writeHead(code, { "Content-Type": "application/json" })
      .end(JSON.stringify({ status: code === 200 ? "ok" : "error", result }));
    if (serviceFailure) return reply(503, "");
    if (!user) return reply(401, "");
    if (url.pathname === "/health") {
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        status: "ok", healthy: true, auth_mode: authMode, role, user_id: user, account_id: accountId
      }));
    }
    dataCalls++;
    const files = [
      { uri: path(user) + "/shared-name.md", abstract: "own summary <mark>"}, { uri: path(user === "alice" ? "bob" : "alice") + "/other-only.md" },
      { uri: path(user) + "-not-allowed/injected.md" }, { uri: path(user) + "/child/wrong.md" }
    ];
    if (url.pathname === "/api/v1/search/find") {
      let source = "";
      for await (const input of req) source += input;
      const query = JSON.parse(source);
      assert.deepEqual(query, { query: "example", target_uri: path(user), limit: 40 });
      if (searchMode === "stalled") return;
      return reply(200, { resources: searchMode === "empty" ? [] : files });
    }
    if (url.pathname === "/api/v1/fs/ls") {
      assert.equal(url.searchParams.get("uri"), path(user));
      return reply(200, files);
    }
    assert.equal(url.pathname, "/api/v1/content/read");
    if (url.searchParams.get("uri") !== path(user) + "/shared-name.md") return reply(404, "");
    return reply(200, user + " private <script>alert(1)</script>");
  });
  await listen(bridge);
  const users = ["alice", "bob", "reviewer"].map((username, idx) => ({
    principal: { username, displayName: username, accountId: idx + 1, spaceId: idx + 1 },
    token: randomBytes(32).toString("base64url")
  }));
  const sessions = new Map(users.map(({ principal, token }) => [tokenDigest(token), principal]));
  const app = createPlatformServer({
    principalForSession: value => sessions.get(value), canReviewExpansion: () => true
  }, [], { port: bridge.address().port, spaces: [
    { spaceId: 1, account: "dep_fixture", user: "alice", apiKey: aliceKey }, { spaceId: 2, account: "dep_fixture", user: "bob", apiKey: bobKey }
  ]});
  await listen(app);
  function get(url, user) {
    const headers = user ? { Cookie: sessionCookieName(app.address().port) + "=" + user.token } : {};
    return fetch(origin(app) + url, { headers, redirect: "manual" });
  }
  const [alice, bob, reviewer] = users;
  assert.equal((await get("/knowledge")).headers.get("Location"), "/login");
  const unavailable = await get("/knowledge", reviewer);
  assert.match(await unavailable.text(), /尚未开通/);
  assert.equal((await get("/knowledge/detail?file=shared-name.md", reviewer)).status, 404);
  assert.equal((await get("/knowledge?spaceId=1", bob)).status, 400);
  assert.equal((await get("/knowledge?q=example&spaceId=1", bob)).status, 400);
  assert.equal((await get("/knowledge/detail?file=..%2Falice.md", bob)).status, 404);
  assert.equal(apiCalls, 0);
  for (const input of ["/knowledge", "/knowledge?q=example"]) {
    const result = await get(input, alice);
    assert.equal(result.status, 200);
    const body = await result.text();
    assert.match(body, /shared-name.md/);
    assert.match(body, /own summary &lt;mark&gt;/);
    assert.doesNotMatch(body, /other-only|injected|wrong.md|private &lt;script&gt;/);
  }
  const readA = await get("/knowledge/detail?file=shared-name.md", alice);
  assert.equal(readA.headers.get("Cache-Control"), "no-store");
  assert.match(await readA.text(), /alice private &lt;script&gt;/);
  const readB = await get("/knowledge/detail?file=shared-name.md", bob);
  const textB = await readB.text();
  assert.match(textB, /bob private &lt;script&gt;/);
  assert.doesNotMatch(textB, /alice|X-API-Key|viking:\/\//);
  assert.equal((await get("/knowledge/detail?file=other-only.md", bob)).status, 404);
  assert.equal((await get("/knowledge/detail?file=shared-name.md&q=example&q=other", alice)).status, 404);
  const searchedSource = await (await get("/knowledge?q=example", alice)).text();
  assert.match(searchedSource, /href="\/knowledge\/detail\?file=shared-name\.md&amp;q=example"/);
  const previewFromSearch = await (await get("/knowledge/detail?file=shared-name.md&q=example", alice)).text();
  assert.match(previewFromSearch, /href="\/knowledge\?q=example">返回知识库/);
  searchMode = "empty";
  const empty = await get("/knowledge?q=example", alice);
  assert.equal(empty.status, 200);
  assert.match(await empty.text(), /没有匹配的资料。/);
  searchMode = "stalled";
  const timeout = await get("/knowledge?q=example", alice);
  assert.equal(timeout.status, 503);
  const timeoutPage = await timeout.text();
  assert.doesNotMatch(timeoutPage, /没有匹配的资料/);
  const retry = timeoutPage.match(/href="([^"]+)">重试读取资料/)[1];
  assert.equal(retry, "/knowledge?q=example");
  searchMode = "normal";
  const refreshed = await get(retry, alice);
  assert.equal(refreshed.status, 200);
  assert.match(await refreshed.text(), /shared-name.md/);
  const before = dataCalls;
  async function rejectIdentity() {
    const mode = await get("/knowledge", alice);
    assert.equal(mode.status, 503);
    assert.doesNotMatch(await mode.text(), /shared-name/);
    assert.equal(dataCalls, before);
  }
  authMode = "dev";
  await rejectIdentity();
  authMode = "api_key";
  role = "admin";
  await rejectIdentity();
  role = "user";
  accountId = "wrong_place";
  await rejectIdentity();
  accountId = "dep_fixture";
  keyToUser.set(aliceKey, "bob");
  await rejectIdentity();
  keyToUser.set(aliceKey, "alice");
  serviceFailure = true;
  assert.equal((await get("/knowledge/detail?file=shared-name.md", alice)).status, 503);
});
