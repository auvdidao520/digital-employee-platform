import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { openStore, readTeamAdminAudit } from "../src/store.js";
import { createPlatformServer } from "../src/server.js";

const entry = fileURLToPath(new URL("../src/main.js", import.meta.url));

function databaseFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "dep-node-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "platform.sqlite");
}

function envFor(file) {
  return { ...process.env, DEP_NODE_DB: file, DEP_NODE_PORT: "0", DEP_NODE_DISPATCH_APPROVALS: "" };
}

function addAccount(file, { username, displayName, password }) {
  const result = spawnSync(process.execPath, [entry, "create-account", username, displayName], {
    env: envFor(file), input: password + "\n", encoding: "utf8", timeout: 10_000
  });
  if (result.error) throw result.error;
  return result;
}

async function start(t, file, port = "0", approvals = "") {
  const child = spawn(process.execPath, [entry], {
    env: { ...envFor(file), DEP_NODE_PORT: port, DEP_NODE_DISPATCH_APPROVALS: approvals }, stdio: ["ignore", "pipe", "pipe"]
  });
  const finished = once(child, "exit");
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await finished;
  }
  t.after(stop);

  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const url = await new Promise((resolve, reject) => {
    let output = "";
    child.stdout.on("data", chunk => {
      output += chunk;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(new URL(match[0]));
    });
    finished.then(([code]) => reject(new Error(`服务退出 (${code})：${errors}`)), reject);
  });

  function http(path, options = {}) {
    const headers = new Headers(options.headers);
    if (options.cookie) headers.set("Cookie", options.cookie);
    if (options.method === "POST" && !headers.has("Origin")) headers.set("Origin", url.origin);
    return fetch(new URL(path, url), { ...options, redirect: "manual", headers });
  }

  function login(account, cookie) {
    return http("/login", {
      method: "POST", body: new URLSearchParams({ username: account.username, password: account.password }), cookie
    });
  }
  return { http, login, stop, url };
}

function readCookie(response) {
  const header = response.headers.get("Set-Cookie");
  assert.match(header, /^dep_node_session_\d+=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  return header.split(";")[0];
}

test("从 Node CLI 和 HTTP 入口验证账号、隔离、重启和注销", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  let app = await start(t, file);
  const alice = { username: "alice.test", displayName: "林 <示例>", password: randomBytes(18).toString("hex") };
  const bob = { username: "bob.test", displayName: "陈测试", password: randomBytes(18).toString("hex") };

  assert.equal((await app.http("/")).headers.get("Location"), "/login");
  const loginPage = await app.http("/login");
  assert.equal(loginPage.status, 200);
  assert.equal(loginPage.headers.get("Referrer-Policy"), "same-origin");
  assert.match(await loginPage.text(), /<form method="post" action="\/login">/);
  assert.match((await app.http("/style.css")).headers.get("Content-Type"), /^text\/css/);
  assert.equal((await app.http("/space")).headers.get("Location"), "/login");
  assert.equal((await app.http("/api/session")).status, 401);
  assert.equal((await app.login(alice)).status, 401);
  for (const account of [alice, bob]) {
    const result = addAccount(file, account);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(addAccount(file, alice).status, 1);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  const loginA = await app.login(alice);
  assert.equal(loginA.status, 303);
  assert.equal(loginA.headers.get("Location"), "/space");
  const cookieA = readCookie(loginA);
  const cookieB = readCookie(await app.login(bob));
  const spaceA = await (await app.http("/api/space", { cookie: cookieA })).json();
  const spaceB = await (await app.http("/api/space", { cookie: cookieB })).json();
  assert.equal(spaceA.name, alice.displayName + "的个人空间");
  assert.equal(spaceB.name, bob.displayName + "的个人空间");
  assert.notEqual(spaceA.id, spaceB.id);
  assert.equal((await app.http("/api/space?spaceId=" + spaceB.id, { cookie: cookieA })).status, 400);
  assert.equal((await app.http("/api/space/" + spaceB.id, { cookie: cookieA })).status, 404);

  const pageA = await app.http("/space", { cookie: cookieA });
  assert.equal(pageA.status, 200);
  assert.equal(pageA.headers.get("Cache-Control"), "no-store");
  const html = await pageA.text();
  assert.match(html, /林 &lt;示例&gt;的个人空间/);
  assert.doesNotMatch(html, /陈测试|林 <示例>/);
  const session = await (await app.http("/api/session", { cookie: cookieA })).json();
  assert.deepEqual(Object.keys(session).sort(), ["accountId", "displayName", "username"]);
  assert.equal(session.username, alice.username);
  const db = new DatabaseSync(file);
  try {
    const record = db.prepare("SELECT salt, hash FROM accounts WHERE username = ?").get(alice.username);
    assert.equal(record.salt.length, 16);
    assert.equal(record.hash.length, 32);
    assert.notEqual(Buffer.from(record.hash).toString(), alice.password);
    const digest = createHash("sha256").update(cookieA.split("=")[1]).digest("hex");
    assert.equal(db.prepare("SELECT digest FROM sessions WHERE account_id = ?").get(session.accountId).digest, digest);
  } finally {
    db.close();
  }

  const port = app.url.port;
  await app.stop();
  app = await start(t, file, port);
  const readSpace = cookie => app.http("/api/space", { cookie }).then(response => response.json());
  assert.deepEqual(await readSpace(cookieA), spaceA);
  const rotated = readCookie(await app.login(alice, cookieA));
  assert.notEqual(rotated, cookieA);
  assert.equal((await app.http("/api/space", { cookie: cookieA })).status, 401);

  const logout = await app.http("/logout", { method: "POST", cookie: rotated });
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.get("Location"), "/login");
  assert.match(logout.headers.get("Set-Cookie"), /Max-Age=0/);
  assert.equal((await app.http("/api/session", { cookie: rotated })).status, 401);
  assert.deepEqual(await readSpace(cookieB), spaceB);
  const expired = new DatabaseSync(file);
  try {
    expired.prepare("UPDATE sessions SET expires_at = ?").run(Date.now() - 1);
  } finally {
    expired.close();
  }
  assert.equal((await app.http("/api/space", { cookie: cookieB })).status, 401);
});

test("拒绝不合法输入、跨站请求和其他应用的数据库", { timeout: 15_000 }, async t => {
  const file = databaseFixture(t);
  const bob = { username: "bob.test", displayName: "陈测试", password: randomBytes(18).toString("hex") };
  assert.equal(addAccount(file, { ...bob, username: "a/b" }).status, 1);
  assert.equal(addAccount(file, bob).status, 0);
  const app = await start(t, file);
  const cookie = readCookie(await app.login(bob));
  const post = (body, options = {}) => app.http("/login", { body, method: "POST", ...options });

  assert.equal((await post(new URLSearchParams([["username", bob.username], ["password", bob.password], ["spaceId", "1"]]))).status, 400);
  assert.equal((await post(new URLSearchParams({ username: bob.username, password: "short" }))).status, 400);
  assert.equal((await post(new URLSearchParams({ username: bob.username, password: randomBytes(18).toString("hex") }))).status, 401);
  const body = new URLSearchParams({ username: bob.username, password: bob.password });
  assert.equal((await post(body, { headers: { Origin: "https://example.invalid" } })).status, 403);
  assert.equal((await post(JSON.stringify(Object.fromEntries(body)))).status, 415);
  assert.equal((await post(new URLSearchParams({ username: bob.username, password: "a".repeat(4200) }))).status, 413);
  assert.equal((await app.http("/logout", { method: "POST", cookie, headers: { Origin: "null" } })).status, 403);
  const wrongMethod = await app.http("/logout", { cookie });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("Allow"), "POST");
  assert.equal((await app.http("/api/space", { cookie })).status, 200);
  assert.equal((await app.http("/api/space", { cookie: cookie + "; " + cookie })).status, 401);

  const invalidHost = await new Promise((resolve, reject) => {
    const req = request(app.url, { headers: { Host: "example.invalid" } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(invalidHost, 400);

  const foreign = join(file, "..", "foreign.sqlite");
  const db = new DatabaseSync(foreign);
  db.exec("CREATE TABLE existing_app (value TEXT); INSERT INTO existing_app VALUES ('preserve')");
  db.close();
  const before = readFileSync(foreign);
  const result = addAccount(foreign, bob);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /拒绝打开非本平台/);
  assert.deepEqual(readFileSync(foreign), before);
});


test("CLI 保留密码开头字符，两个端口共用浏览器时会话仍独立", { timeout: 20_000 }, async t => {
  const firstDb = databaseFixture(t);
  const secondDb = databaseFixture(t);
  const first = { username: "first.test", displayName: "第一个平台", password: "\uFEFF" + randomBytes(18).toString("hex") };
  const second = { username: "second.test", displayName: "第二个平台", password: randomBytes(18).toString("hex") };
  assert.equal(addAccount(firstDb, first).status, 0);
  assert.equal(addAccount(secondDb, second).status, 0);
  const a = await start(t, firstDb);
  const b = await start(t, secondDb);
  const jar = new Map();
  function accept(response) {
    const cookie = response.headers.get("Set-Cookie").split(";")[0];
    const split = cookie.indexOf("=");
    const name = cookie.slice(0, split);
    if (cookie.length === split + 1) jar.delete(name);
    else jar.set(name, cookie);
  }
  const sessionCookies = () => [...jar.values()].join("; ");

  const loginA = await a.login(first);
  const loginB = await b.login(second);
  assert.equal(loginA.status, 303);
  assert.equal(loginB.status, 303);
  accept(loginA);
  accept(loginB);
  assert.equal(jar.size, 2);
  for (const [app, account] of [[a, first], [b, second]]) {
    const res = await app.http("/api/session", { cookie: sessionCookies() });
    assert.equal((await res.json()).username, account.username);
  }
  accept(await b.http("/logout", { method: "POST", cookie: sessionCookies() }));
  assert.equal((await a.http("/api/session", { cookie: sessionCookies() })).status, 200);
  assert.equal((await b.http("/api/session", { cookie: sessionCookies() })).status, 401);
});


test("受保护路由每个请求只解析一次会话", async t => {
  let queries = 0;
  const session = { accountId: 1, username: "qa.owner", displayName: "验收用户", spaceId: 4 };
  const server = createPlatformServer({
    principalForSession: () => (++queries === 1 ? session : undefined)
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const port = server.address().port;
  const origin = "http://127.0.0.1:" + port;
  const cookie = "dep_node_session_" + port + "=" + randomBytes(32).toString("base64url");
  for (const path of ["/space", "/api/session", "/api/space"]) {
    queries = 0;
    const response = await fetch(origin + path, { headers: { Cookie: cookie }, redirect: "manual" });
    assert.equal(response.status, 200, path);
    await response.text();
    assert.equal(queries, 1, path);
  }
});


test("团队登记只在所属空间可见，非破坏升级保留旧会话", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const first = { username: "team.a", displayName: "同部门甲", password: randomBytes(18).toString("hex") };
  const second = { username: "team.b", displayName: "同部门乙", password: randomBytes(18).toString("hex") };
  for (const account of [first, second]) assert.equal(addAccount(file, account).status, 0);
  let app = await start(t, file);
  const cookies = [];
  for (const account of [first, second]) cookies.push(readCookie(await app.login(account)));
  const port = app.url.port;
  await app.stop();
  // 恢复第一个发布版本的结构，保留原账号、空间和会话数据。
  const v1 = new DatabaseSync(file);
  try { v1.exec("DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; DROP TABLE team_admin_audit; DROP TABLE team_expansion_reviewers; DROP TABLE team_expansion_requests; DROP TABLE team_employee_quotas; DROP TABLE dispatch_attachments; DROP TABLE dispatch_destinations; DROP TABLE dispatch_results; DROP TABLE dispatch_acceptances; DROP TABLE dispatch_intents; DROP TABLE vika_bindings; DROP TABLE team_members; PRAGMA user_version = 1;"); }
  finally { v1.close(); }

  function register(owner, role, name, key) {
    return spawnSync(process.execPath, [entry, "register-member", owner, role, name, key], {
      env: envFor(file), encoding: "utf8", timeout: 10_000
    }).status;
  }
  app = await start(t, file, port);
  const getTeam = cookie => app.http("/team", { cookie });
  assert.equal((await getTeam()).headers.get("Location"), "/login");
  assert.match(await (await getTeam(cookies[0])).text(), /团队还没有成员/);
  assert.equal(register(first.username, "leader", "甲方领导", "vika-a-leader"), 0);
  assert.equal(register(first.username, "employee", "甲方 <员工>", "vika-a-employee"), 0);
  assert.equal(register(second.username, "employee", "乙方员工", "vika-a-employee"), 1);
  assert.equal(register(first.username, "leader", "重复领导", "vika-a-leader-two"), 1);
  assert.equal(register("missing.user", "employee", "不存在的账号", "vika-c"), 1);
  assert.equal(register(second.username, "employee", "乙方员工", "vika-b-employee"), 0);
  const htmlA = await (await getTeam(cookies[0])).text();
  const htmlB = await (await getTeam(cookies[1])).text();
  assert.match(htmlA, /甲方领导.*数字领导/s);
  assert.match(htmlA, /甲方 &lt;员工&gt;.*待验证/s);
  assert.doesNotMatch(htmlA, /乙方员工|vika-a-employee/);
  assert.match(htmlB, /乙方员工/);
  assert.doesNotMatch(htmlB, /甲方/);
  assert.match(htmlA, /href="\/team" aria-current="page"/);
  await app.stop();
  app = await start(t, file, port);
  assert.match(await (await getTeam(cookies[0])).text(), /甲方领导/);
});

test("团队仅为当前空间的已批准员工提供会话入口，撤销授权后旧地址失效", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const [owner, outsider] = ["owner", "outside"].map(name => ({
    username: name + ".team",
    displayName: name,
    password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, outsider]) assert.equal(addAccount(file, account).status, 0);
  const store = openStore(file);
  try {
    for (const [username, role, name, key] of [
      [owner.username, "employee", "可用员工", "owner-approved"],
      [owner.username, "employee", "待批准员工", "owner-pending"],
      [owner.username, "employee", "归档员工", "owner-past"],
      [owner.username, "leader", "独立领导", "owner-lead"],
      [outsider.username, "employee", "另一个账号的员工", "other-active"]
    ]) assert.equal(store.registerMember(username, role, name, key), true);
  } finally { store.close(); }
  const db = new DatabaseSync(file);
  try { db.prepare("UPDATE vika_bindings SET state = 'archived' WHERE member_id = 3").run(); }
  finally { db.close(); }
  const approvalFile = join(dirname(file), "team-approvals.json");
  const token = randomBytes(32).toString("hex"), expectedBinding = randomUUID();
  writeFileSync(approvalFile, JSON.stringify([{ spaceId: 1, memberId: 1, generation: 1,
    bindingKey: "owner-approved", port: 49123, expectedBinding, token }]), { mode: 0o600 });
  let app = await start(t, file, "0", approvalFile);
  const [ownerCookie, otherCookie] = await Promise.all([owner, outsider].map(async x => readCookie(await app.login(x))));
  const roster = await (await app.http("/team", { cookie: ownerCookie })).text();
  assert.match(roster, /可用员工.*可派工.*href="\/conversations\?employee=1"/s);
  assert.match(roster, /待批准员工.*待验证/s);
  assert.match(roster, /归档员工.*已归档/s);
  const leaderCard=roster.match(/独立领导(?:(?!<\/li>)[\s\S])*/)?.[0] ?? "";
  assert.match(leaderCard,/待验证.*领导工具未获授权/s);
  assert.doesNotMatch(roster, /已授权协作|已授权汇总/);
  assert.equal((roster.match(/\/conversations\?employee=/g) ?? []).length, 1);
  for (const hidden of [token, expectedBinding, "owner-approved", "另一个账号的员工"]) {
    assert.equal(roster.includes(hidden), false);
  }
  const direct = "/conversations?employee=1";
  let reply = await app.http(direct, { cookie: ownerCookie });
  assert.equal(reply.status, 200);
  assert.match(await reply.text(), /<option value="1" selected>可用员工/);
  reply = await app.http(direct, { cookie: otherCookie });
  assert.equal(reply.status, 404);
  assert.doesNotMatch(await reply.text(), /可用员工/);
  assert.equal((await app.http("/conversations?employee=2", { cookie: ownerCookie })).status, 404);
  assert.equal((await app.http("/conversations?employee=1&space=1", { cookie: ownerCookie })).status, 400);
  assert.equal((await app.http(direct, { cookie: ownerCookie, method: "POST" })).status, 400);
  const port = app.url.port;
  await app.stop();
  app = await start(t, file, port);
  const freshRoster = await (await app.http("/team", { cookie: ownerCookie })).text();
  assert.doesNotMatch(freshRoster, /\/conversations\?employee=/);
  assert.equal((await app.http(direct, { cookie: ownerCookie })).status, 404);
});

test("任务看板从会话派生归属，显示最近草稿但不带执行内容", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const first = { username: "tasks.a", displayName: "甲方", password: randomBytes(18).toString("hex") };
  const second = { username: "tasks.b", displayName: "乙方", password: randomBytes(18).toString("hex") };
  for (const account of [first, second]) assert.equal(addAccount(file, account).status, 0);
  const app = await start(t, file);
  const cookieA = readCookie(await app.login(first));
  const cookieB = readCookie(await app.login(second));
  const getTasks = cookie => app.http("/tasks", { cookie });
  assert.equal((await getTasks()).headers.get("Location"), "/login");
  assert.match(await (await getTasks(cookieA)).text(), /目前没有派工草稿/);
  const s = openStore(file);
  let newest;
  try {
    assert.equal(s.registerMember(first.username, "employee", "甲方 <员工>", "fixture-a"), true);
    assert.equal(s.registerMember(second.username, "employee", "乙方员工", "fixture-b"), true);
    for (let i = 1; i <= 51; i++) {
      const title = i === 51 ? "甲方 <最新草稿>" : "甲方草稿_" + String(i).padStart(2, "0");
      const result = s.recordDispatchIntent(1, { memberId: 1, requestId: randomUUID(), title, instruction: "私有执行指令甲" });
      assert.equal(result.state, "recorded");
      newest = result.intent;
    }
    assert.equal(s.recordDispatchIntent(2, {
      memberId: 2, requestId: randomUUID(), title: "仅乙方可见", instruction: "私有执行指令乙"
    }).state, "recorded");
    const drafts = s.dispatchDraftsForSpace(1);
    assert.equal(drafts.length, 50);
    assert.deepEqual({ ...drafts[0] }, { title: newest.title, assignee: "甲方 <员工>" });
    assert.equal(drafts.at(-1).title, "甲方草稿_02");
  } finally { s.close(); }
  const res = await getTasks(cookieA);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  const html = await res.text();
  assert.match(html, /href="\/tasks" aria-current="page"/);
  assert.match(html, /id="draft-filter"[^>]* hidden/);
  assert.match(html, /<script src="\/tasks-filter\.js" defer><\/script>/);
  const filterScript = await app.http("/tasks-filter.js", { cookie: cookieA });
  assert.match(filterScript.headers.get("Content-Type"), /^text\/javascript/);
  assert.match(await filterScript.text(), /addEventListener\("input", update\)/);
  assert.match(html, /甲方 &lt;最新草稿&gt;.*甲方 &lt;员工&gt;.*未发送/s);
  assert.doesNotMatch(html, /甲方草稿_01|乙方|私有执行指令|fixture-a/);
  assert.equal(html.includes(newest.attemptKey), false);
  assert.equal(html.includes(newest.requestId), false);
  const receipts = openStore(file);
  try {
    assert.equal(receipts.recordDispatchAcceptance(1, {
      intentId: newest.id, bindingGeneration: newest.bindingGeneration,
      attemptKey: newest.attemptKey, bridgeBinding: randomUUID()
    }), "recorded");
  } finally { receipts.close(); }
  const pendingOnly = await (await getTasks(cookieA)).text();
  const draftTable = pendingOnly.match(/<table id="draft-table"[\s\S]*?<\/table>/)?.[0];
  assert.ok(draftTable);
  assert.doesNotMatch(draftTable, /最新草稿/);
  assert.match(pendingOnly, /派工与回传.*最新草稿.*实例已接收/s);
  assert.match(pendingOnly, /甲方草稿_01/);

  const own = await (await getTasks(cookieB)).text();
  assert.match(own, /仅乙方可见.*乙方员工.*未发送/s);
  assert.doesNotMatch(own, /甲方|私有执行指令/);
  assert.equal((await app.http("/tasks?spaceId=2", { cookie: cookieA })).status, 400);
  assert.equal((await app.http("/tasks", { cookie: cookieA, method: "POST" })).status, 405);
  assert.equal((await app.http("/tasks/1", { cookie: cookieA })).status, 404);
  assert.equal((await app.http("/logout", { cookie: cookieA, method: "POST" })).status, 303);
  assert.equal((await getTasks(cookieA)).headers.get("Location"), "/login");
});


test("会话派工动态只显示本人已有接收回执的记录", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const accounts = ["甲", "乙"].map((displayName, i) => ({
    username: "conversation." + i, displayName, password: randomBytes(18).toString("hex")
  }));
  for (const account of accounts) assert.equal(addAccount(file, account).status, 0);
  let app = await start(t, file);
  const cookies = await Promise.all(accounts.map(async account => readCookie(await app.login(account))));
  const load = cookie => app.http("/conversations", { cookie });
  assert.equal((await load()).headers.get("Location"), "/login");
  assert.match(await (await load(cookies[0])).text(), /暂无派工记录/);

  const store = openStore(file);
  const bridgeBinding = randomUUID();
  const accepted = [];
  try {
    for (const [i, account] of accounts.entries()) {
      assert.equal(store.registerMember(account.username, "employee", account.displayName + "方员工", "qa-conversation-" + i), true);
    }
    const draft = (spaceId, title) => store.recordDispatchIntent(spaceId, {
      memberId: spaceId, requestId: randomUUID(), title, instruction: "私有执行指令"
    }).intent;
    draft(1, "仅在任务看板的草稿");
    accepted.push(draft(1, "甲方 <已接收>"), draft(1, "甲方另一条接收记录"), draft(2, "乙方已接收"));
    for (const intent of accepted) {
      const attempt = { intentId: intent.id, bindingGeneration: intent.bindingGeneration, attemptKey: intent.attemptKey, bridgeBinding };
      assert.equal(store.recordDispatchAcceptance(intent.spaceId, attempt), "recorded");
      if (intent === accepted[0] || intent.spaceId === 2) assert.equal(store.recordDispatchResult(intent.spaceId, attempt, {
        state: "result", taskId: "t1", round: 1, reportId: 1, summary: "私有报告摘要",
        draft: intent.spaceId === 1 ? "甲的私有报告正文 <保留>" : "乙的私有报告正文"
      }), "recorded");
    }
  } finally { store.close(); }

  const response = await load(cookies[0]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  const html = await response.text();
  assert.match(html, /href="\/conversations" aria-current="page"/);
  assert.match(html, /href="\/tasks">查看派工草稿/);
  assert.match(html, /甲方 &lt;已接收&gt;.*甲方员工.*实例已接收.*平台已记录报告/s);
  const anchors = page => [...page.matchAll(/href="#(dispatch-[\w-]{43})"/g)].map(([, anchor]) => anchor);
  const ownAnchors = anchors(html);
  assert.equal(ownAnchors.length, 2);
  assert.equal(new Set(ownAnchors).size, 2);
  for (const anchor of ownAnchors) assert.ok(html.includes('id="' + anchor + '"'));
  assert.doesNotMatch(html, /(?:href="#|id=")dispatch-\d+"/);
  assert.match(html, /href="#conversation-list">返回派工动态/);
  assert.doesNotMatch(html, /乙方|私有|仅在任务看板的草稿|<textarea|type="file"/);
  for (const { id, attemptKey, requestId } of accepted) {
    const nonce = attemptKey.slice(String(id).length + 1);
    for (const value of [attemptKey, requestId, nonce, bridgeBinding]) assert.equal(html.includes(value), false);
  }

  const other = await (await load(cookies[1])).text();
  assert.equal(anchors(other).length, 1);
  assert.equal(ownAnchors.some(anchor => other.includes(anchor)), false);
  assert.match(other, /乙方已接收.*平台已记录报告/s);
  assert.doesNotMatch(other, /甲方|私有/);
  const otherAnchor = anchors(other)[0];
  const makeStatusPath = requested => "/api/dispatch-status?" +
    new URLSearchParams(requested.map(anchor => ["anchor", anchor]));
  const statusPath = makeStatusPath([...ownAnchors, otherAnchor]);
  assert.equal((await app.http(statusPath)).status, 401);
  for (const invalid of ["/api/dispatch-status", statusPath + "&spaceId=2",
    makeStatusPath(["dispatch-invalid"]), makeStatusPath(Array(51).fill(ownAnchors[0]))]) {
    assert.equal((await app.http(invalid, { cookie: cookies[0] })).status, 400);
  }
  const readStatuses = async (cookie, path) => {
    const response = await app.http(path, { cookie });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return (await response.json()).statuses;
  };
  assert.deepEqual(await readStatuses(cookies[0], statusPath), {
    [ownAnchors[0]]: "accepted", [ownAnchors[1]]: "reported"
  });
  assert.deepEqual(await readStatuses(cookies[1], statusPath), { [otherAnchor]: "reported" });
  const board = await (await app.http("/tasks", { cookie: cookies[0] })).text();
  assert.match(board, /派工草稿.*派工与回传/s);
  assert.match(board, /甲方 &lt;已接收&gt;.*平台已记录报告/s);
  assert.doesNotMatch(board, /乙方|私有报告正文|任务已完成/);
  const paths = ownAnchors.map(anchor => "/tasks/detail?anchor=" + anchor);
  assert.ok(paths.every(path => html.includes(path) && board.includes(path)));
  const records = await Promise.all(paths.map(path => app.http(path, { cookie: cookies[0] })));
  for (const record of records) {
    assert.equal(record.status, 200);
    assert.equal(record.headers.get("Cache-Control"), "no-store");
  }
  const [awaiting, reported] = await Promise.all(records.map(x => x.text()));
  assert.match(awaiting, /平台未记录结果/);
  assert.match(reported, /甲的私有报告正文 &lt;保留&gt;/);
  assert.doesNotMatch(reported, /乙的私有报告正文|私有执行指令|任务已完成/);
  assert.equal((await app.http(paths[1], { cookie: cookies[1] })).status, 404);
  assert.equal((await app.http(paths[1])).headers.get("Location"), "/login");
  const otherDetail = await (await app.http("/tasks/detail?anchor=" + anchors(other)[0], { cookie: cookies[1] })).text();
  assert.match(otherDetail, /乙的私有报告正文/);
  assert.doesNotMatch(otherDetail, /甲的私有报告正文/);
  assert.equal((await app.http("/conversations?spaceId=2", { cookie: cookies[0] })).status, 400);
  assert.equal((await app.http("/conversations", { method: "POST", cookie: cookies[0] })).status, 415);
  const port = app.url.port;
  await app.stop();
  app = await start(t, file, port);
  assert.deepEqual(anchors(await (await load(cookies[0])).text()), ownAnchors);
});

for (const [path, method, label, empty] of [
  ["/tasks", "taskBoardForSpace", "任务看板", "目前没有派工草稿。"],
  ["/conversations", "conversationsForSpace", "会话", "暂无派工记录。"]
]) {
  test(label + "读取失败时返回 500，保留导航并能通过刷新恢复", async t => {
    const session = { accountId: 1, username: "qa.owner", displayName: "验收用户", spaceId: 4 };
    let failing = true;
    const secret = "private fixture error details";
    const logged = t.mock.method(console, "error", () => {});
    const server = createPlatformServer({
      principalForSession: () => session,
      conversationsForSpace: () => [],
      [method](spaceId) {
        assert.equal(spaceId, session.spaceId);
        if (failing) throw new Error(secret);
        return path === "/tasks" ? { drafts: [], records: [] } : [];
      }
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server.listen(0, "127.0.0.1"), "listening");
    const port = server.address().port;
    const cookie = "dep_node_session_" + port + "=" + randomBytes(32).toString("base64url");
    const load = () => fetch("http://127.0.0.1:" + port + path, { headers: { Cookie: cookie } });
    const failed = await load();
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.get("Cache-Control"), "no-store");
    const failure = await failed.text();
    assert.ok(failure.includes('href="' + path + '" aria-current="page"'));
    assert.ok(failure.includes('role="alert">暂时无法加载' + label + '，请稍后刷新。'));
    assert.equal(failure.includes(secret), false);
    assert.equal(failure.includes(empty), false);
    assert.equal(logged.mock.callCount(), 1);

    failing = false;
    const recovered = await load();
    assert.equal(recovered.status, 200);
    const html = await recovered.text();
    assert.ok(html.includes(empty));
    assert.doesNotMatch(html, /role="alert"/);
  });
}

test("外观切换资源遵循静态路由和 CSP，登录与工作台共用唯一控件", async t => {
  const session = { accountId: 1, username: "qa.owner", displayName: "验收用户", spaceId: 4 };
  const server = createPlatformServer({
    principalForSession: () => session,
    membersForSpace: () => [],
    employeeQuotaForSpace: () => ({ quota: null, used: 0 }),
    teamRoleProfileForSpace: () => null,
    canReviewExpansion: () => false,
    taskBoardForSpace: () => ({ drafts: [], records: [] }),
    conversationsForSpace: () => []
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const port = server.address().port;
  const origin = "http://127.0.0.1:" + port;
  const cookie = "dep_node_session_" + port + "=" + randomBytes(32).toString("base64url");

  for (const path of ["/login", "/space", "/team", "/tasks", "/conversations"]) {
    const headers = path === "/login" ? {} : { Cookie: cookie };
    const response = await fetch(origin + path, { headers, redirect: "manual" });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("Content-Security-Policy"), /script-src 'self';/);
    assert.doesNotMatch(response.headers.get("Content-Security-Policy"), /unsafe-inline|unsafe-eval/);
    const html = await response.text();
    assert.equal(html.match(/<fieldset class="theme-control" aria-label="外观">/g)?.length, 1);
    assert.match(html, /<input type="radio" name="theme" autocomplete="off" value="system" checked>/);
    assert.match(html, /<input type="radio" name="theme" autocomplete="off" value="light">/);
    assert.match(html, /<input type="radio" name="theme" autocomplete="off" value="dark">/);
    assert.match(html, /<link id="dark-theme"[^>]+media="\(prefers-color-scheme: dark\)">/);
    assert.match(html, /<script src="\/theme\.js"><\/script>/);
  }

  for (const [path, mime] of [["/theme.js", "text/javascript"], ["/theme-dark.css", "text/css"]]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("Content-Type"), mime + "; charset=utf-8");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    await response.text();
  }
});

test("会话经批准映射向隔离桥真实入队，只以匹配回执确认并原键重试", { timeout: 30_000 }, async t => {
  const file = databaseFixture(t);
  const dir = dirname(file);
  const [owner, outsider] = ["owner", "other"].map(name => ({
    username: name + ".send", displayName: name, password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, outsider]) assert.equal(addAccount(file, account).status, 0);
  const legacy = { memberId: 1, requestId: randomUUID(), instruction: "本地旧草稿" };
  const store = openStore(file);
  try {
    assert.equal(store.registerMember(owner.username, "employee", "批准员工", "approved-member"), true);
    assert.equal(store.registerMember(outsider.username, "employee", "其他员工", "unapproved-member"), true);
    assert.equal(store.recordDispatchIntent(1, { ...legacy, title: legacy.instruction }).state, "recorded");
  } finally { store.close(); }

  async function listen(server) {
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    await once(server.listen(0, "127.0.0.1"), "listening");
    return server.address().port;
  }
  const enginePort = await listen(createServer((_req, res) =>
    res.end(JSON.stringify({ connectors: { dep: { running: true } } }))));
  const reserve = createServer();
  await once(reserve.listen(0, "127.0.0.1"), "listening");
  const bridgePort = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));

  const native = new DatabaseSync(join(dir, "superagent.sqlite3"));
  native.exec("CREATE TABLE tasks (id, status, summary, question, draft, runtime, origin_source, origin_event, created_at_ms)");
  native.close();
  const marker = randomUUID();
  const token = randomBytes(24).toString("hex");
  writeFileSync(join(dir, ".dep-binding-id"), marker, { mode: 0o600 });
  const bridgeEntry = new URL("../../tools/dep-connector-poc/platform-bridge.mjs", import.meta.url);
  const bridge = spawn(process.execPath, [fileURLToPath(bridgeEntry)], {
    env: { DEP_RUNTIME_DATA: dir, DEP_BRIDGE_PORT: String(bridgePort),
      DEP_ENGINE_URL: "http://127.0.0.1:" + enginePort, DEP_BRIDGE_TOKEN: token, DEP_CONNECTOR_NAME: "dep" },
    stdio: "ignore"
  });
  const bridgeExited = once(bridge, "exit");
  t.after(async () => { if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill(); await bridgeExited; });
  const bridgeUrl = "http://127.0.0.1:" + bridgePort;
  for (let retries = 0; ; retries++) {
    const ready = await fetch(bridgeUrl + "/health", { headers: { Authorization: "Bearer " + token } }).catch(() => null);
    if (ready?.ok) { assert.equal((await ready.json()).binding, marker); break; }
    assert.ok(retries < 40 && bridge.exitCode === null, "测试桥未就绪");
    await delay(50);
  }

  const forwarded = [];
  let mode = "timeout";
  const relay = await listen(createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    forwarded.push(JSON.parse(body));
    const result = await fetch(bridgeUrl + req.url, {
      method: req.method, body,
      headers: Object.fromEntries(["authorization", "x-dep-binding", "content-type"].map(name => [name, req.headers[name]]))
    });
    const receipt = await result.json();
    if (mode === "timeout") { mode = "forward"; return; }
    if (mode === "wrong-file") { mode = "forward"; receipt.attachmentDigest = "0".repeat(64); }
    if (mode === "wrong-receipt") { mode = "forward"; receipt.binding = randomUUID(); }
    res.writeHead(result.status, { "Content-Type": "application/json" }).end(JSON.stringify(receipt));
  }));

  const approvalFile = join(dir, "approvals.json");
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "approved-member",
    port: relay, expectedBinding: marker, token };
  const setApproval = value => writeFileSync(approvalFile, JSON.stringify([value]), { mode: 0o600 });
  setApproval(approval);
  let app = await start(t, file, "0", approvalFile);
  const cookies = await Promise.all([owner, outsider].map(async account => readCookie(await app.login(account))));
  const page = async cookie => (await app.http("/conversations", { cookie })).text();
  const send = (cookie, params, headers) => app.http("/conversations", {
    method: "POST", cookie, body: new URLSearchParams(params), headers
  });
  const retry = (cookie, anchor, extra = {}) => app.http("/conversations/retry", {
    method: "POST", cookie, body: new URLSearchParams({ anchor, ...extra })
  });
  const form = await page(cookies[0]);
  assert.match(form, /<option value="1">批准员工/);
  assert.doesNotMatch(form, /其他员工/);
  const values = { memberId: 1, requestId: /name="requestId" value="([^"]+)"/.exec(form)[1],
    instruction: "摘录 <合成文档>\n保留正文" };
  assert.doesNotMatch(await page(cookies[1]), /<textarea|批准员工/);
  assert.equal((await send(cookies[1], values)).status, 403);
  assert.equal((await send(cookies[0], { ...values, memberId: 2 })).status, 403);
  assert.equal((await send(cookies[0], values, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await send(cookies[0], { ...values, spaceId: 2 })).status, 400);
  assert.equal((await send(cookies[0], legacy)).status, 409);
  assert.equal(forwarded.length, 0);

  await t.test("转义后超过桥请求上限，零写入零投递，修正后可沿原表单编号提交", async () => {
    const instruction = "过大正文" + "\u0001".repeat(5900);
    assert.ok(Buffer.byteLength(instruction) < 32_768);
    assert.ok(Buffer.byteLength(JSON.stringify({ text: instruction })) > 32_768);
    const tooLarge = await send(cookies[0], { ...values, instruction });
    assert.equal(tooLarge.status, 400);
    assert.match(await tooLarge.text(), /32 KiB/);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT 1 FROM dispatch_intents WHERE request_id = ?").get(values.requestId), undefined);
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM dispatch_destinations").get().count, 0);
    } finally { db.close(); }
    assert.equal(forwarded.length, 0);
  });

  const uncertain = await send(cookies[0], values);
  assert.equal(uncertain.status, 502);
  const retryHtml = await uncertain.text();
  assert.match(retryHtml, /接收未确认.*重试同次派工/s);
  assert.match(retryHtml, /摘录 &lt;合成文档&gt;\n保留正文/);
  assert.equal(retryHtml.includes(values.requestId), false);
  assert.doesNotMatch(await page(cookies[0]), /实例已接收/);
  const drafts = await (await app.http("/tasks", { cookie: cookies[0] })).text();
  assert.match(drafts, /本地旧草稿/);
  assert.doesNotMatch(drafts.match(/<table id="draft-table"[\s\S]*?<\/table>/)?.[0] ?? "", /摘录/);
  assert.match(drafts, /摘录 .*接收未确认/s);
  assert.equal(forwarded.length, 1);

  const pendingPage = await page(cookies[0]);
  assert.match(pendingPage, /摘录 &lt;合成文档&gt;.*接收未确认/s);
  const anchor = /href="\/conversations\/detail\?anchor=(dispatch-[\w-]{43})"/.exec(pendingPage)[1];
  for (const secret of [values.requestId, forwarded[0].key, token, marker]) {
    assert.equal(pendingPage.includes(secret), false);
  }
  assert.doesNotMatch(await page(cookies[1]), /摘录|接收未确认/);
  const foreignRetry=await retry(cookies[1],anchor);
  assert.equal(foreignRetry.status,404);
  assert.doesNotMatch(await foreignRetry.text(),/摘录|合成文档/);
  assert.equal((await retry(cookies[0], anchor, { instruction: "伪造文本" })).status, 400);
  assert.equal(forwarded.length, 1);

  const port = app.url.port;
  await app.stop();
  app = await start(t, file, port, approvalFile);
  assert.ok((await page(cookies[0])).includes(anchor));
  const [first, duplicate] = await Promise.all([retry(cookies[0], anchor), retry(cookies[0], anchor)]);
  assert.equal(first.status, 303);
  assert.match(first.headers.get("Location"), /^\/conversations#dispatch-[\w-]{43}$/);
  assert.equal(duplicate.headers.get("Location"), first.headers.get("Location"));
  assert.equal(forwarded.length, 2);
  assert.deepEqual(forwarded[1], forwarded[0]);
  const queue = join(dir, "dep-state", "queue");
  const files = readdirSync(queue);
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(readFileSync(join(queue, files[0]), "utf8")).content.text, values.instruction);
  const acceptedPage = await page(cookies[0]);
  assert.match(acceptedPage, /摘录 &lt;合成文档&gt;.*实例已接收.*暂无已记录报告/s);
  assert.doesNotMatch(await page(cookies[1]), /摘录/);
  for (const secret of [token, marker, forwarded[0].key]) assert.equal(acceptedPage.includes(secret), false);
  assert.equal((await send(cookies[0], { ...values, instruction: "修改后的正文" })).status, 409);
  assert.equal(forwarded.length, 2);

  mode = "wrong-receipt";
  const pending = { ...values, requestId: randomUUID(), instruction: "桥返回不匹配标记" };
  assert.equal((await send(cookies[0], pending)).status, 502);
  const stillPending = await page(cookies[0]);
  assert.match(stillPending, /桥返回不匹配标记.*接收未确认/s);
  const pendingAnchor = /href="\/conversations\/detail\?anchor=(dispatch-[\w-]{43})"/.exec(stillPending)[1];

  await app.stop();
  setApproval({ ...approval, expectedBinding: randomUUID() });
  app = await start(t, file, port, approvalFile);
  assert.equal((await retry(cookies[0], pendingAnchor)).status, 409);
  assert.equal(forwarded.length, 3);
  await app.stop();
  setApproval({ ...approval, generation: 2 });
  app = await start(t, file, port, approvalFile);
  assert.doesNotMatch(await page(cookies[0]), /<textarea/);
  assert.equal((await retry(cookies[0], pendingAnchor)).status, 403);
  assert.equal(forwarded.length, 3);

  const exported = await app.http("/exports", { method: "POST", cookie: cookies[0] });
  assert.equal(exported.status,200);
  const publicIndex = await exported.text();
  assert.doesNotMatch(publicIndex,/摘录|合成文档|保留正文/);
  assert.match(publicIndex,/dispatch-/);

  await t.test("附件随派工入队，回执必须匹配；隔离 Connector 可读取原始字节", async () => {
    await app.stop();
    setApproval(approval);
    app = await start(t, file, port, approvalFile);
    const bytes = Buffer.from("附件交付验证\n<中文>");
    const fields = { memberId: 1, requestId: randomUUID(), instruction: "附带文件",
      attachmentName: "验收.txt", attachmentContent: bytes.toString("base64") };
    assert.equal((await send(cookies[1], fields)).status, 403);
    assert.equal((await send(cookies[0], { ...fields, attachmentName: "demo.pdf" })).status, 400);
    assert.equal((await send(cookies[0], {
      ...fields, attachmentContent: Buffer.alloc(4097, 65).toString("base64")
    })).status, 400);
    assert.equal(forwarded.length, 3);

    mode = "wrong-file";
    assert.equal((await send(cookies[0], fields)).status, 502);
    const attachmentPage = await page(cookies[0]);
    const links = [...attachmentPage.matchAll(/href="\/conversations\/detail\?anchor=(dispatch-[\w-]{43})"/g)];
    const attachmentAnchor = links[0][1];
    assert.equal((await app.http("/conversations/detail?anchor=" + attachmentAnchor, { cookie: cookies[1] })).status, 404);
    const ownDetail = await app.http("/conversations/detail?anchor=" + attachmentAnchor, { cookie: cookies[0] });
    assert.match(await ownDetail.text(), /验收\.txt/);
    await app.stop();
    app = await start(t, file, port, approvalFile);
    assert.equal((await retry(cookies[0], attachmentAnchor)).status, 303);
    assert.deepEqual(forwarded[4], forwarded[3]);
    assert.equal((await send(cookies[0], { ...fields, attachmentContent: Buffer.from("changed").toString("base64") })).status, 409);
    assert.equal(forwarded.length, 5);
    const env = { DEP_STATE_DIR: join(dir, "dep-state"), DEP_CONNECTOR_NAME: "dep" };
    const connector = new URL("../../tools/dep-connector-poc/connector.mjs", import.meta.url);
    const key = forwarded[3].key;
    const keyMatch = createHash("sha256").update(bytes).digest("hex");
    const eventId = "dep-task-" + key + "-a1";
    const frames = child => {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      return async predicate => {
        for (;;) {
          const { value, done } = await lines.next();
          assert.equal(done, false, "Connector exited before returning evidence");
          const frame = JSON.parse(value);
          if (predicate(frame)) return frame;
        }
      };
    };
    const child = spawn(process.execPath, [fileURLToPath(connector)], { env, stdio: ["pipe", "pipe", "ignore"] });
    const done = once(child, "exit");
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await done; });
    const next = frames(child);
    const command = (id, operation, payload) => child.stdin.write(JSON.stringify({ id, type: "REQUEST", operation, payload }) + "\n");
    command("spec", "spec");
    const spec = await next(frame => frame.request_id === "spec");
    assert.ok(spec.result.manifest.queries.includes("message.media"));
    command("start", "start");
    const event = await next(frame => frame.type === "EVENT" && frame.id === eventId);
    assert.deepEqual(event.content.attachments, [{ id: keyMatch, type: "file", name: "验收.txt", size: bytes.length }]);
    assert.doesNotMatch(JSON.stringify(event), new RegExp(fields.attachmentContent));
    command("read", "action", { name: "message.media", input: { message_id: event.message.id, key: keyMatch } });
    const result = await next(frame => frame.request_id === "read");
    assert.equal(result.ok, true);
    assert.deepEqual(readFileSync(result.result.media[0].path), bytes);
    command("bad", "action", { name: "message.media", input: { message_id: event.message.id, key: "0".repeat(64) } });
    assert.equal((await next(frame => frame.request_id === "bad")).ok, false);
    command("stop", "stop");
    await done;
  });
});

test("未确认详情只向所属空间显示对应原文，同标题和长正文仍可区分", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const [owner, outsider] = ["owner", "other"].map(name => ({
    username: name + ".detail", displayName: name, password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, outsider]) assert.equal(addAccount(file, account).status, 0);
  const fragments = ["第一份 <原文> " + "a".repeat(3500), "第二份 &原文 " + "b".repeat(3500)];
  const store = openStore(file);
  try {
    assert.equal(store.registerMember(owner.username, "employee", "测试员工", "detail-member"), true);
    const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "detail-member",
      port: 31000, expectedBinding: randomUUID() };
    for (const fragment of fragments) {
      assert.equal(store.recordDispatchIntent(1, {
        memberId: 1, requestId: randomUUID(), title: "相同标题", instruction: "相同标题\n" + fragment
      }, approval).state, "recorded");
    }
  } finally { store.close(); }

  const app = await start(t, file);
  const [cookie, foreignCookie] = await Promise.all([owner, outsider].map(async account => readCookie(await app.login(account))));
  const summary = await (await app.http("/conversations", { cookie })).text();
  const paths = [...summary.matchAll(/href="(\/conversations\/detail\?anchor=dispatch-[\w-]{43})"/g)].map(([, path]) => path);
  assert.equal(paths.length, 2);
  assert.notEqual(paths[0], paths[1]);
  assert.doesNotMatch(summary, /第一份|第二份|查看派工原文/);
  assert.equal((await app.http(paths[0])).headers.get("Location"), "/login");
  const foreign = await app.http(paths[0], { cookie: foreignCookie });
  assert.equal(foreign.status, 404);
  assert.doesNotMatch(await foreign.text(), /相同标题|第二份/);
  assert.equal((await app.http(paths[0] + "&spaceId=2", { cookie })).status, 400);

  for (const [i, path] of paths.entries()) {
    const response = await app.http(path, { cookie });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const page = await response.text();
    assert.match(page, /<h2>相同标题<\/h2>/);
    assert.match(page, /<summary>查看派工原文<\/summary>/);
    assert.match(page, /action="\/conversations\/retry"/);
    const fragment = fragments[1 - i].replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    assert.ok(page.includes("<pre>\n相同标题\n" + fragment + "</pre>"));
    assert.equal(page.includes(fragments[i].slice(0, 3)), false);
  }
  const css = await (await app.http("/style.css")).text();
  assert.match(css, /\.dispatch-original pre\s*\{[^}]*white-space:\s*pre-wrap;[^}]*overflow-wrap:\s*anywhere;/);
});

test("工单只查询已确认的原实例，可信最终报告落库且跨空间不可见", { timeout: 20_000 }, async t => {
  const marker = randomUUID();
  const token = randomBytes(24).toString("hex");
  const file = databaseFixture(t);
  const [owner, other] = ["owner", "other"].map(name => ({
    username: name + ".report", displayName: name, password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, other]) assert.equal(addAccount(file, account).status, 0);
  const calls = [];
  let result = { state: "in-progress" };
  let returnBinding = marker;
  const bridge = createServer((req, res) => {
    calls.push({ method: req.method, url: req.url });
    assert.equal(req.headers.authorization, "Bearer " + token);
    assert.equal(req.headers["x-dep-binding"], marker);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      binding: returnBinding, key: req.url.split("/").at(-1), result
    }));
  });
  await once(bridge.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  const approval = { spaceId: 1, memberId: 1, generation: 1, bindingKey: "approved-report",
    port: bridge.address().port, expectedBinding: marker, token };
  const approvalFile = join(dirname(file), "approved.json");
  writeFileSync(approvalFile, JSON.stringify([approval]), { mode: 0o600 });
  const store = openStore(file);
  let accepted;
  let pending;
  try {
    assert.equal(store.registerMember(owner.username, "employee", "原员工", approval.bindingKey), true);
    const reserve = title => store.recordDispatchIntent(1, {
      memberId: 1, requestId: randomUUID(), title, instruction: title
    }, approval).intent;
    accepted = reserve("等待回传");
    pending = reserve("没有接收回执");
    assert.equal(store.recordDispatchAcceptance(1, {
      intentId: accepted.id, bindingGeneration: accepted.bindingGeneration,
      attemptKey: accepted.attemptKey, bridgeBinding: marker
    }), "recorded");
  } finally { store.close(); }

  let app = await start(t, file, "0", approvalFile);
  const [cookie, otherCookie] = await Promise.all([owner, other].map(async account => readCookie(await app.login(account))));
  const board = await (await app.http("/tasks", { cookie })).text();
  const anchors = [...board.matchAll(/\/tasks\/detail\?anchor=(dispatch-[\w-]{43})/g)].map(x => x[1]);
  assert.equal(anchors.length, 2);
  const [pendingAnchor, acceptedAnchor] = anchors;
  const detail = "/tasks/detail?anchor=" + acceptedAnchor;
  const pull = (auth, anchor, headers) => app.http("/tasks/refresh-report", {
    method: "POST", cookie: auth, body: new URLSearchParams({ anchor }), headers
  });
  assert.match(await (await app.http(detail, { cookie })).text(), /查询员工报告/);
  assert.equal(calls.length, 0);
  assert.equal((await pull(cookie, pendingAnchor)).status, 404);
  assert.equal((await pull(otherCookie, acceptedAnchor)).status, 404);
  assert.equal((await pull(cookie, acceptedAnchor, { Origin: "https://invalid.example" })).status, 403);
  assert.equal(calls.length, 0);

  const waiting = await pull(cookie, acceptedAnchor);
  assert.equal(waiting.status, 303);
  const noticePath = waiting.headers.get("Location");
  assert.ok(noticePath.startsWith(detail + "&notice="));
  for (let i = 0; i < 2; i++) {
    assert.match(await (await app.http(noticePath, { cookie })).text(), /原员工仍在处理/);
  }
  assert.equal((await app.http(noticePath, { cookie: otherCookie })).status, 404);
  const secondOwnerCookie = readCookie(await app.login(owner));
  assert.notEqual(secondOwnerCookie, cookie);
  const sameOwnerDifferentSession = await app.http(noticePath, { cookie: secondOwnerCookie });
  assert.equal(sameOwnerDifferentSession.status, 200);
  assert.doesNotMatch(await sameOwnerDifferentSession.text(), /原员工仍在处理/);
  assert.match(await (await app.http(noticePath, { cookie })).text(), /原员工仍在处理/);
  result = { state: "result", taskId: "t1", round: 1, reportId: 2, summary: "一项结果", draft: "原报告 <保留>" };
  returnBinding = randomUUID();
  const mismatch = await pull(cookie, acceptedAnchor);
  assert.match(await (await app.http(mismatch.headers.get("Location"), { cookie })).text(), /未能核实最终报告/);
  returnBinding = marker;
  const saved = await pull(cookie, acceptedAnchor);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("Location"), detail);
  const page = await (await app.http(detail, { cookie })).text();
  assert.match(page, /平台已记录报告.*原报告 &lt;保留&gt;/s);
  assert.doesNotMatch(page, /查询员工报告/);
  assert.equal((await app.http(detail, { cookie: otherCookie })).status, 404);
  assert.equal((await pull(cookie, acceptedAnchor)).status, 303);
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ({
    method: "GET", url: "/work-order-results/" + accepted.attemptKey
  })));
  const port = app.url.port;
  await app.stop();
  app = await start(t, file, port);
  assert.match(await (await app.http(detail, { cookie })).text(), /原报告 &lt;保留&gt;/);
});

test("增员申请、满额审批和绑定只在各自空间，拒绝重复审批", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const [owner, other] = ["one", "two"].map(name => ({
    username: name + ".expansion", displayName: name, password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, other]) assert.equal(addAccount(file, account).status, 0);
  const cli = (...args) => spawnSync(process.execPath, [entry, ...args], {
    env: envFor(file), encoding: "utf8", timeout: 10_000
  });
  const ok = (...args) => {
    const result = cli(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  ok("set-employee-quota", owner.username, "1");
  ok("set-employee-quota", other.username, "0");
  ok("register-member", owner.username, "leader", "测试领导", "leader-expansion");
  ok("register-member", owner.username, "employee", "现有员工", "employee-expansion");
  assert.equal(cli("register-member", owner.username, "employee", "绕过审批", "extra-expansion").status, 1);
  assert.equal(cli("set-employee-quota", owner.username, "0").status, 1);

  const app = await start(t, file);
  const [cookie, otherCookie] = await Promise.all([owner, other].map(async account => readCookie(await app.login(account))));
  const route = "/team/expansion";
  const input = { name: "专用 <测试> 员工", role: "engineering", purpose: "验证 &隔离" };
  const send = (cookie, fields, headers) => app.http(route, {
    method: "POST", cookie, body: new URLSearchParams(fields), headers
  });
  const load = async cookie => (await app.http(route, { cookie })).text();
  assert.equal((await app.http(route)).headers.get("Location"), "/login");
  assert.match(await (await app.http("/team", { cookie })).text(), /员工额度 1 \/ 1/);
  assert.equal((await send(cookie, { ...input, spaceId: 2 })).status, 400);
  assert.equal((await send(cookie, input, { Origin: "https://invalid.example" })).status, 403);
  assert.equal((await send(cookie, { ...input, role: "leader" })).status, 400);
  for (const response of await Promise.all([send(cookie, input), send(cookie, input)])) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Location"), route);
  }
  const first = await load(cookie);
  assert.match(first, /专用 &lt;测试&gt; 员工.*技术 · 待审批.*验证 &amp;隔离/s);
  assert.doesNotMatch(await load(otherCookie), /专用|隔离/);
  const pending = JSON.parse(ok("list-expansion", owner.username));
  assert.equal(pending.length, 1);
  assert.deepEqual(JSON.parse(ok("list-expansion", other.username)), []);
  const id = String(pending[0].id);
  assert.equal(cli("decide-expansion", other.username, id, "approved").status, 1);
  const attempt = args => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [entry, ...args], { env: envFor(file), stdio: "ignore" });
    p.once("error", reject);
    p.once("exit", resolve);
  });
  const outcomes = await Promise.all(Array.from({ length: 2 }, () => attempt(["decide-expansion", owner.username, id, "approved"])));
  assert.deepEqual(outcomes.sort(), [0, 1]);
  assert.match(await load(cookie), /技术 · 已批准/);
  const approvedTeam = await (await app.http("/team", { cookie })).text();
  assert.match(approvedTeam, /员工额度 2 \/ 2/);
  assert.match(approvedTeam, /专用 &lt;测试&gt; 员工.*待绑定/s);
  assert.doesNotMatch(await (await app.http("/team", { cookie: otherCookie })).text(), /专用|待绑定/);
  const store = openStore(file);
  let member;
  try { member = store.expansionRequestsForSpace(1)[0].memberId; } finally { store.close(); }
  assert.equal(cli("bind-approved-employee", other.username, String(member), "foreign-bind").status, 1);
  ok("bind-approved-employee", owner.username, String(member), "new-owner-only");
  assert.equal(cli("bind-approved-employee", owner.username, String(member), "repeat-bind").status, 1);
  assert.doesNotMatch(await (await app.http("/team", { cookie })).text(), /待绑定/);
  assert.equal((await send(cookie, { ...input, name: "驳回测试" })).status, 303);
  const rejected = JSON.parse(ok("list-expansion", owner.username))[0];
  ok("decide-expansion", owner.username, String(rejected.id), "rejected");
  assert.match(await load(cookie), /驳回测试.*已驳回/s);
  const team = await (await app.http("/team", { cookie })).text();
  assert.match(team, /员工额度 2 \/ 2/);
  assert.doesNotMatch(team, /驳回测试/);
  const raw = ok("list-admin-audit", owner.username);
  assert.doesNotMatch(raw, /验证|驳回|new-owner-only|leader-expansion|employee-expansion/);
  const ledger = JSON.parse(raw);
  assert.deepEqual(ledger.entries.map(row => row.action), [
    "request.rejected", "employee.bound", "request.approved", "member.registered", "member.registered", "quota.set"
  ]);
  assert.ok(ledger.entries.every(row => row.actor === "host" && row.actorKind === "host"));
  assert.equal(ledger.entries[2].quota, 2);
  assert.equal(ledger.entries[2].requestId, Number(id));
  assert.equal(ledger.entries[1].memberId, member);
  assert.deepEqual(JSON.parse(ok("list-admin-audit", other.username)).entries.map(row => row.action), ["quota.set"]);
  assert.equal(cli("list-admin-audit", owner.username, "-1").status, 1);

  const unicode = { name: "🧪".repeat(60), role: "engineering", purpose: "𠮷".repeat(300) };
  assert.ok(String(new URLSearchParams(unicode)).length > 4096);
  assert.equal((await send(cookie, unicode)).status, 303);
  assert.match(await load(cookie), new RegExp(unicode.purpose));
  assert.equal((await send(cookie, { ...input, name: "🧪".repeat(61) })).status, 400);
  assert.equal((await send(cookie, { ...input, purpose: "𠮷".repeat(301) })).status, 400);
  assert.equal((await send(cookie, { ...unicode, purpose: "𠮷".repeat(315) })).status, 413);
});

test("网页增员审批需要独立授权，不能自审，撤权及并发提交不会越权", { timeout: 20_000 }, async t => {
  const file = databaseFixture(t);
  const [owner, admin, outsider] = ["owner", "admin", "other"].map(name => ({
    username: name + ".review", displayName: name, password: randomBytes(18).toString("hex")
  }));
  for (const account of [owner, admin, outsider]) assert.equal(addAccount(file, account).status, 0);
  const store = openStore(file);
  t.after(() => store.close());
  const reviewer = action => spawnSync(process.execPath, [entry, "set-expansion-reviewer", admin.username, action],
    { env: envFor(file), encoding: "utf8" });
  assert.equal(store.setEmployeeQuota(owner.username, 0), true);
  function create(spaceId, name) {
    assert.equal(store.createExpansionRequest(spaceId, { name, role: "product", purpose: "用途 <私有>" }), "created");
  }
  create(1, "申请甲");
  create(1, "申请乙");
  create(2, "管理员自己的申请");
  const ownRequest = store.pendingExpansionRequests(admin.username)[0].id;
  const [first, second] = store.pendingExpansionRequests(owner.username);
  const app = await start(t, file);
  const [userCookie, adminCookie, otherCookie] = await Promise.all([owner, admin, outsider]
    .map(async account => readCookie(await app.login(account))));
  const review = "/team/review";
  const load = cookie => app.http(review, { cookie });
  const team = async cookie => (await app.http("/team", { cookie })).text();
  const submit = (cookie, id, decision, headers) => app.http(review, {
    method: "POST", cookie, body: new URLSearchParams({ id, decision }), headers
  });
  assert.equal((await load()).headers.get("Location"), "/login");
  assert.equal((await load(adminCookie)).status, 403);
  assert.doesNotMatch(await team(adminCookie), /href="\/team\/review"/);
  assert.equal(reviewer("grant").status, 0);
  assert.match(await team(adminCookie), /href="\/team\/review"/);
  assert.doesNotMatch(await team(userCookie), /href="\/team\/review"/);
  assert.equal((await load(userCookie)).status, 403);
  assert.equal((await submit(otherCookie, first.id, "approved")).status, 403);
  const dashboard = await load(adminCookie);
  assert.equal(dashboard.headers.get("Cache-Control"), "no-store");
  const html = await dashboard.text();
  assert.match(html, /申请甲.*owner\.review.*员工额度 0 \/ 0.*用途 &lt;私有&gt;/s);
  assert.doesNotMatch(html, /管理员自己的申请/);
  assert.equal((await submit(adminCookie, ownRequest, "approved")).status, 409);
  assert.equal((await submit(adminCookie, first.id, "approved", { Origin: "https://invalid.example" })).status, 403);
  assert.equal((await submit(adminCookie, first.id, "grant")).status, 400);
  const approved = await Promise.all([
    submit(adminCookie, first.id, "approved"), submit(adminCookie, first.id, "approved")
  ]);
  assert.deepEqual(approved.map(r => r.status).sort(), [303, 409]);
  assert.equal(approved.find(r => r.status === 303).headers.get("Location"), review);
  assert.deepEqual({ ...store.employeeQuotaForSpace(1) }, { quota: 1, used: 1 });
  const rejected = await submit(adminCookie, second.id, "rejected");
  assert.equal(rejected.status, 303);
  assert.deepEqual({ ...store.employeeQuotaForSpace(1) }, { quota: 1, used: 1 });
  assert.match(await (await load(adminCookie)).text(), /没有待审批/);
  const applicant = await (await app.http("/team/expansion", { cookie: userCookie })).text();
  assert.match(applicant, /申请甲.*已批准/s);
  assert.match(applicant, /申请乙.*已驳回/s);
  assert.doesNotMatch(await team(adminCookie), /申请甲/);

  create(1, "撤权后不可处理");
  const newId = store.pendingExpansionRequests(owner.username)[0].id;
  assert.equal(reviewer("revoke").status, 0);
  assert.equal((await load(adminCookie)).status, 403);
  assert.equal((await submit(adminCookie, newId, "approved")).status, 403);
  assert.equal(store.pendingExpansionRequests(owner.username)[0].id, newId);
  const ownerAudit = readTeamAdminAudit(file, owner.username);
  assert.deepEqual(ownerAudit.entries.map(row => [row.action, row.actor, row.actorKind]), [
    ["request.rejected", admin.username, "account"], ["request.approved", admin.username, "account"], ["quota.set", "host", "host"]
  ]);
  assert.deepEqual(readTeamAdminAudit(file, admin.username).entries.map(row => row.action), ["reviewer.revoked", "reviewer.granted"]);
  assert.deepEqual(readTeamAdminAudit(file, outsider.username).entries, []);
  assert.equal((await app.http("/team/audit", { cookie: adminCookie })).status, 404);
});


test("宿主管理记录按账号分页，写入失败时业务变更一起回滚", t => {
  const file = databaseFixture(t);
  const [owner, other] = ["audit.owner", "audit.other"];
  for (const username of [owner, other]) {
    assert.equal(addAccount(file, { username, displayName: username, password: randomBytes(18).toString("hex") }).status, 0);
  }
  const store = openStore(file);
  t.after(() => store.close());
  for (let quota = 0; quota < 55; quota++) assert.equal(store.setEmployeeQuota(owner, quota), true);
  assert.equal(store.setEmployeeQuota(owner, 54), true);
  assert.equal(store.setEmployeeQuota(other, 999), true);
  const first = readTeamAdminAudit(file, owner);
  assert.equal(first.entries.length, 50);
  const second = readTeamAdminAudit(file, owner, first.nextBefore);
  assert.deepEqual(second.entries.map(row => row.quota), [4, 3, 2, 1, 0]);
  assert.equal(second.nextBefore, null);
  assert.equal(readTeamAdminAudit(file, other).entries[0].quota, 999);
  assert.equal(readTeamAdminAudit(file, "missing"), null);

  const connection = new DatabaseSync(file);
  try {
    connection.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON team_admin_audit
      BEGIN SELECT RAISE(ABORT, 'sample error'); END;`);
    assert.throws(() => store.setEmployeeQuota(owner, 55), /sample error/);
    assert.equal(store.employeeQuotaForSpace(1).quota, 54);
    assert.equal(readTeamAdminAudit(file, owner).entries[0].quota, 54);
  } finally { connection.close(); }
});


test("审计 CLI 只读，既不初始化缺失数据库，也不迁移旧版本", t => {
  const file = databaseFixture(t);
  const owner = "audit.old";
  function run(...args) {
    return spawnSync(process.execPath, [entry, "list-admin-audit", owner, ...args],
      { env: envFor(file), encoding: "utf8" });
  }
  assert.equal(run("invalid").status, 1);
  assert.equal(run().status, 1);
  assert.equal(existsSync(file), false);
  assert.equal(addAccount(file, { username: owner, displayName: owner, password: randomBytes(18).toString("hex") }).status, 0);
  const old = new DatabaseSync(file);
  try { old.exec("DROP INDEX dispatch_destinations_marker_owner; DROP TABLE delivery_archive_files; DROP TABLE member_dispatch_pauses; DROP TABLE team_role_profiles; DROP TABLE member_knowledge_grants; DROP TABLE leader_goals; DROP TABLE dispatch_followups; DROP TABLE daily_runs; DROP TABLE daily_schedules; DROP TABLE dispatch_terminal_observations; DROP TABLE conversation_archives; ALTER TABLE dispatch_intents DROP COLUMN created_at; DROP TABLE task_owner_reviews; DROP TABLE knowledge_imports; DROP TABLE dispatch_public_anchors; DROP TABLE team_admin_audit; PRAGMA user_version = 9"); } finally { old.close(); }
  assert.equal(run().status, 1);
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(check.prepare("PRAGMA user_version").get().user_version, 9);
    assert.equal(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'team_admin_audit'").get(), undefined);
  } finally { check.close(); }
});


test("审批队列与写入暂不可用时保留工作台和明确恢复入口", async t => {
  const principal = { accountId: 1, spaceId: 1, username: "operator.test", displayName: "独立审批员" };
  let queueUnavailable = true;
  const error = new Error("internal approval fixture");
  t.mock.method(console, "error", () => {});
  const server = createPlatformServer({
    principalForSession: () => principal,
    expansionReviewQueue: () => { if (queueUnavailable) throw error; return []; },
    canReviewExpansion: () => true,
    reviewExpansion: () => { throw error; }
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const port = server.address().port;
  const cookie = "dep_node_session_" + port + "=" + randomBytes(32).toString("base64url");
  const url = "http://127.0.0.1:" + port + "/team/review";
  const get = () => fetch(url, { headers: { Cookie: cookie } });
  async function checkFailure(response) {
    const result = await response;
    assert.equal(result.status, 500);
    const body = await result.text();
    assert.match(body, /我的团队/);
    assert.match(body, /暂时无法完成审批操作/);
    assert.match(body, /href="\/team\/review">重新打开审批队列/);
    assert.doesNotMatch(body, /internal approval fixture|没有待审批/);
  }
  await checkFailure(get());
  queueUnavailable = false;
  await checkFailure(fetch(url, {
    method: "POST", headers: { Cookie: cookie, Origin: new URL(url).origin }, body: new URLSearchParams({ id: "1", decision: "approved" })
  }));
  const recovered = await get();
  assert.equal(recovered.status, 200);
  assert.match(await recovered.text(), /没有待审批/);
});

test("只对本人已有可信报告的任务保存一次验收，退回不触发新派工", { timeout: 20_000 }, async t => {
  const { dispatchAnchor } = await import("../src/dispatch-anchors.js");
  const file = databaseFixture(t);
  const [owner, other] = ["owner","other"].map(value => ({
    username: value + ".task-review", displayName: value, password: randomBytes(18).toString("hex")
  }));
  for (const user of [owner,other]) assert.equal(addAccount(file,user).status,0);
  const s = openStore(file);
  t.after(() => s.close());
  assert.equal(s.registerMember(owner.username,"employee","甲员工","review-alpha"),true);
  assert.equal(s.registerMember(other.username,"employee","乙员工","review-bravo"),true);
  function create(space, member, title, hasReport) {
    const { intent } = s.recordDispatchIntent(space,{memberId:member,requestId:randomUUID(),title,instruction:"fixture"});
    const proof = {...intent,intentId:intent.id,bridgeBinding:randomUUID()};
    assert.equal(s.recordDispatchAcceptance(space,proof),"recorded");
    if (hasReport) assert.equal(s.recordDispatchResult(space,proof,{
      state:"result",taskId:"t1",round:1,reportId:1,summary:"验收报告："+title,draft:"保留原始结果"
    }),"recorded");
    return dispatchAnchor(intent.attemptKey.slice(intent.attemptKey.indexOf("-")+1));
  }
  const mine = create(1,1,"甲方任务",true);
  const otherTask = create(2,2,"乙方任务",true);
  const pending = create(1,1,"暂无报告",false);
  const app = await start(t,file);
  const [a,b] = await Promise.all([owner,other].map(async account=>readCookie(await app.login(account))));
  const url = "/tasks/review";
  const detail = anchor => "/tasks/detail?anchor="+anchor;
  const load = (cookie,anchor) => app.http(detail(anchor),{cookie});
  const review = (cookie, anchor, decision, note) => app.http(url,{
    method:"POST",cookie,body:new URLSearchParams({anchor,decision,note})
  });
  assert.match(await (await load(a,mine)).text(),/保存验收结果/);
  assert.doesNotMatch(await (await load(a,pending)).text(),/人工验收/);
  assert.equal((await review(a,pending,"accepted","")).status,404);
  assert.equal((await review(b,mine,"accepted","")).status,404);
  assert.equal((await review(a,otherTask,"accepted","")).status,404);
  assert.equal((await review(a,mine,"returned","   ")).status,400);
  const connection = new DatabaseSync(file);
  try {
    connection.exec(`CREATE TRIGGER fixture_owner_review_failure BEFORE INSERT ON task_owner_reviews
      BEGIN SELECT RAISE(ABORT,'simulated owner review storage failure'); END`);
    const failed = await review(a,mine,"returned","缺少 <引用>");
    assert.equal(failed.status,503);
    const body = await failed.text();
    assert.match(body,/缺少 &lt;引用&gt;/);
    assert.doesNotMatch(body,/simulated owner review/);
    connection.exec("DROP TRIGGER fixture_owner_review_failure");
    for (const result of await Promise.all([
      review(a,mine,"returned","缺少 <引用>"),review(a,mine,"returned","缺少 <引用>")
    ])) {
      assert.equal(result.status,303);
      assert.equal(result.headers.get("Location"),detail(mine));
    }
    assert.equal(connection.prepare("SELECT COUNT(*) AS count FROM task_owner_reviews").get().count,1);
    assert.equal(connection.prepare("SELECT COUNT(*) AS count FROM dispatch_intents").get().count,3);
    const confirmed = await (await load(a,mine)).text();
    assert.match(confirmed,/已退回，未重新派工.*缺少 &lt;引用&gt;/s);
    assert.doesNotMatch(confirmed,/保存验收结果/);
    const changed = await review(a,mine,"accepted","改动未保存");
    assert.equal(changed.status,409);
    const unchanged = await changed.text();
    assert.match(unchanged,/已退回，未重新派工.*改动未保存/s);
    assert.equal((await review(b,otherTask,"accepted","")).status,303);
    const otherPage = await (await load(b,otherTask)).text();
    assert.match(otherPage,/已验收/);
    assert.doesNotMatch(otherPage,/缺少|甲方/);
  } finally { connection.close(); }
});


test("验收存储同时失去读写能力时不再读库，保留导航与填写的理由", async t => {
  const { dispatchAnchor } = await import("../src/dispatch-anchors.js");
  const anchor = dispatchAnchor(randomUUID());
  const principal = { accountId:1, spaceId:1, username:"owner", displayName:"验收人" };
  let reads = 0;
  t.mock.method(console,"error",()=>{});
  const server=createPlatformServer({
    principalForSession:()=>principal,
    taskEvidenceForAnchor() {
      if (++reads > 1) throw new Error("read failure");
      return { anchor, title:"已收报告", assignee:"员工", report:{summary:"结果",draft:"正文"}, accepted:true, hasReport:true };
    },
    taskReviewForSpace:()=>null,
    reviewTask(){ throw new Error("write failure"); }
  });
  t.after(() => new Promise(resolve=>server.close(resolve)));
  await once(server.listen(0,"127.0.0.1"),"listening");
  const port=server.address().port;
  const base="http://127.0.0.1:"+port;
  const response=await fetch(base+"/tasks/review",{
    method:"POST",headers:{ Cookie:"dep_node_session_"+port+"="+randomBytes(32).toString("base64url"),Origin:base },
    body:new URLSearchParams({anchor,decision:"returned",note:"补充 <原文>"})
  });
  assert.equal(response.status,503);
  const body=await response.text();
  assert.match(body,/工作台/);
  assert.match(body,/补充 &lt;原文&gt;/);
  assert.doesNotMatch(body,/read failure|write failure/);
  assert.equal(reads,1);
});

test("员工交付证据只统计本空间的接收、可信报告及人工判定，并保留来源筛选", async t => {
  const { dispatchAnchor } = await import("../src/dispatch-anchors.js");
  const file=databaseFixture(t);
  const [owner, other]=["alpha","bravo"].map(name=>({
    username:name+".evidence",displayName:name,password:randomBytes(18).toString("hex")
  }));
  for(const account of [owner,other])assert.equal(addAccount(file,account).status,0);
  const store=openStore(file);
  t.after(()=>store.close());
  for(const [username,name,key] of [
    [owner.username,"甲员工","evidence-alpha"],[owner.username,"未有证据员工","evidence-empty"],
    [other.username,"乙员工","evidence-bravo"]
  ]) assert.equal(store.registerMember(username,"employee",name,key),true);
  function create(space,member,title,recorded,withReport) {
    const {intent}=store.recordDispatchIntent(space,{
      memberId:member,requestId:randomUUID(),title,instruction:"不公开全文"
    });
    const proof={intentId:intent.id,bindingGeneration:intent.bindingGeneration,attemptKey:intent.attemptKey,bridgeBinding:randomUUID()};
    if(recorded) assert.equal(store.recordDispatchAcceptance(space,proof),"recorded");
    if(withReport) assert.equal(store.recordDispatchResult(space,proof,{state:"result",taskId:"t1",round:1,reportId:1,
      summary:"私有正文 "+title,draft:"只能在详情显示"}),"recorded");
    return dispatchAnchor(intent.attemptKey.slice(intent.attemptKey.indexOf("-")+1));
  }
  const mine=create(1,1,"甲方样本",true,true);
  const theirs=create(2,3,"乙方样本",true,true);
  create(1,1,"未接收草稿",false,false);
  create(1,1,"有回执无报告",true,false);
  assert.equal(store.reviewTask({spaceId:1,accountId:1},mine,"returned","待补来源",1),"recorded");
  const app=await start(t,file);
  const [a,b]=await Promise.all([owner,other].map(async account=>readCookie(await app.login(account))));
  const board="/team/evidence", detail="/tasks/detail";
  assert.equal((await app.http(board)).headers.get("Location"),"/login");
  const allA=await (await app.http(board,{cookie:a})).text();
  assert.match(allA,/甲员工.*已接收.*<dd>2<\/dd>.*已记录报告.*<dd>1<\/dd>.*已退回.*<dd>1<\/dd>/s);
  assert.match(allA,/未有证据员工.*暂无可核对的派工证据/s);
  assert.match(allA,/甲方样本.*已退回/s);
  assert.match(allA,/近期派工中已记录报告的样本/);
  assert.doesNotMatch(allA,/乙方|私有正文|未接收草稿|有回执无报告/);
  const filtered=await (await app.http(board+"?employee=1",{cookie:a})).text();
  assert.match(filtered,/value="1" selected/);
  assert.match(filtered,new RegExp("anchor="+mine+"&amp;evidenceEmployee=1"));
  const source=detail+"?anchor="+mine+"&evidenceEmployee=1";
  const item=await (await app.http(source,{cookie:a})).text();
  assert.match(item,/私有正文 甲方样本/);
  assert.match(item,/href="\/team\/evidence\?employee=1">返回员工交付证据/);
  assert.equal((await app.http(source,{cookie:b})).status,404);
  assert.equal((await app.http(board+"?employee=3",{cookie:a})).status,404);
  assert.equal((await app.http(board+"?employee=x",{cookie:a})).status,400);
  const boardB=await (await app.http(board,{cookie:b})).text();
  assert.match(boardB,new RegExp("anchor="+theirs+"&amp;evidenceEmployee=all"));
  assert.doesNotMatch(boardB,/甲方|待补来源/);
  const review=await app.http("/tasks/review",{method:"POST",cookie:b,body:new URLSearchParams({
    anchor:theirs,decision:"accepted",note:"",evidenceEmployee:"3"
  })});
  assert.equal(review.status,303);
  assert.equal(review.headers.get("Location"),detail+"?anchor="+theirs+"&evidenceEmployee=3");
});

test("导出仅包含当前空间可见索引，不携带附件内容、报告正文或实例配置", async t => {
  const file=databaseFixture(t);
  const users=["alpha","bravo","empty"].map(name=>({
    username:name+".export",displayName:name,password:randomBytes(18).toString("hex")
  }));
  for(const user of users)assert.equal(addAccount(file,user).status,0);
  const store=openStore(file);
  t.after(()=>store.close());
  for(let index=0;index<2;index++){
    const {username}=users[index];
    const id=index+1;
    const bindingKey="hidden-bridge-"+id;
    assert.equal(store.registerMember(username,"employee",id===1?"甲方员工":"乙方员工",bindingKey),true);
    const proof=randomUUID();
    const attachment={name:"hidden-file.txt",content:Buffer.from("hidden attachment "+id).toString("base64")};
    const {intent}=store.recordDispatchIntent(id,{
      memberId:id,requestId:randomUUID(),title:id===1?"甲方结果":"乙方结果",instruction:"private instruction "+id,
      attachment
    },{spaceId:id,memberId:id,generation:1,bindingKey,port:31000+id,expectedBinding:proof});
    const receipt={intentId:intent.id,bindingGeneration:intent.bindingGeneration,attemptKey:intent.attemptKey,bridgeBinding:proof};
    assert.equal(store.recordDispatchAcceptance(id,receipt),"recorded");
    assert.equal(store.recordDispatchResult(id,receipt,{state:"result",taskId:"t1",round:1,reportId:1,
      summary:"raw worker summary",draft:"raw worker report"}),"recorded");
  }
  const app=await start(t,file);
  const cookies=await Promise.all(users.map(async user=>readCookie(await app.login(user))));
  const download=cookie=>app.http("/exports",{method:"POST",cookie});
  assert.equal((await app.http("/exports")).headers.get("Location"),"/login");
  const text=await (await app.http("/exports",{cookie:cookies[0]})).text();
  assert.match(text,/下载个人记录/);
  for(let index=0;index<3;index++){
    const response=await download(cookies[index]);
    assert.equal(response.status,200);
    assert.match(response.headers.get("Content-Disposition"),/attachment; filename=/);
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    const raw=await response.text();
    assert.doesNotMatch(raw,/raw worker|private instruction|hidden-file|hidden-bridge|hidden attachment|31001|甲方结果|乙方结果/);
    const {version,generatedAt,records}=JSON.parse(raw);
    assert.equal(version,1);
    assert.ok(new Date(generatedAt).getTime()>0);
    if(index===2) { assert.deepEqual(records,[]);continue; }
    assert.equal(records.length,1);
    assert.equal(records[0].employee,index===0?"甲方员工":"乙方员工");
    assert.equal(Object.hasOwn(records[0],"title"),false);
    assert.match(records[0].reference,/^dispatch-/);
    assert.equal(records[0].status,"reported");
    assert.equal(records[0].hasAttachment,true);
    assert.equal(records[0].reportAvailable,true);
    assert.equal((await app.http(records[0].source,{cookie:cookies[index]})).status,200);
    assert.equal((await app.http(records[0].source,{cookie:cookies[1-index]})).status,404);
  }
});

test("个人记录导出遇到写入限制或查询异常时不给出残缺文件", async t => {
  const principal={accountId:1,spaceId:1,username:"owner",displayName:"导出用户"};
  let tooMany=true;
  t.mock.method(console,"error",()=>{});
  const server=createPlatformServer({
    principalForSession:()=>principal,
    accountRecordsForExport(space){
      assert.equal(space,1);
      if(tooMany)return {state:"too-many"};
      throw new Error("fixture export failure");
    }
  });
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await once(server.listen(0,"127.0.0.1"),"listening");
  const port=server.address().port;
  const origin="http://127.0.0.1:"+port;
  const download=()=>fetch(origin+"/exports",{method:"POST",headers:{
    Origin:origin,Cookie:"dep_node_session_"+port+"="+randomBytes(32).toString("base64url")
  }});
  const large=await download();
  assert.equal(large.status,422);
  assert.equal(large.headers.get("Content-Disposition"),null);
  assert.match(await large.text(),/未生成不完整的文件/);
  tooMany=false;
  const failed=await download();
  assert.equal(failed.status,503);
  assert.equal(failed.headers.get("Content-Disposition"),null);
  const page=await failed.text();
  assert.match(page,/工作台.*请稍后重试.*下载个人记录/s);
  assert.doesNotMatch(page,/fixture export failure/);
});

test("会话历史筛选和可恢复归档只改本空间会话可见性", async t => {
  const { dispatchAnchor } = await import("../src/dispatch-anchors.js");
  const file=databaseFixture(t);
  const [owner, other]=["alpha","bravo"].map(name=>({
    username:name+".history",displayName:name,password:randomBytes(18).toString("hex")
  }));
  for(const user of [owner,other])assert.equal(addAccount(file,user).status,0);
  const store=openStore(file);
  t.after(()=>store.close());
  for(const [user,worker,key] of [[owner,"甲员工","history-alpha"],[other,"乙员工","history-bravo"]]){
    assert.equal(store.registerMember(user.username,"employee",worker,key),true);
  }
  function create(space,title,review,hasReport=Boolean(review)) {
    const {intent}=store.recordDispatchIntent(space,{memberId:space,requestId:randomUUID(),title,instruction:"保留正文"});
    const anchor=dispatchAnchor(intent.attemptKey.slice(intent.attemptKey.indexOf("-")+1));
    const proof={intentId:intent.id,bindingGeneration:intent.bindingGeneration,attemptKey:intent.attemptKey,bridgeBinding:randomUUID()};
    assert.equal(store.recordDispatchAcceptance(space,proof),"recorded");
    if(hasReport){
      assert.equal(store.recordDispatchResult(space,proof,{state:"result",taskId:"t1",round:1,reportId:1,
        summary:"可信正文",draft:"原始内容"}),"recorded");
      if (review) assert.equal(store.reviewTask({spaceId:space,accountId:space},anchor,review,"依据",1),"recorded");
    }
    return {id:intent.id,anchor};
  }
  const mine=create(1,"甲批准 <测试>","accepted");
  const returned=create(1,"甲未解决","returned");
  const pending=create(1,"甲等待报告",null);
  const theirs=create(2,"乙批准","accepted");
  const unreviewed=create(1,"甲新报告",null,true);
  const known=new DatabaseSync(file);
  try {
    known.prepare("UPDATE dispatch_intents SET created_at=? WHERE id=?").run(Date.parse("2026-11-01T08:01:00Z"),mine.id);
    known.prepare("UPDATE dispatch_intents SET created_at=NULL WHERE id=?").run(pending.id);
  } finally {known.close();}
  const app=await start(t,file);
  const [a,b]=await Promise.all([owner,other].map(async user=>readCookie(await app.login(user))));
  const history="/conversations/history";
  const apply=(cookie,anchor,action,state,q="")=>app.http(history+"/archive",{
    method:"POST",cookie,body:new URLSearchParams({anchor,action,state,employee:"",q,from:"",through:""})
  });
  const fetchHistory=(cookie,query="")=>app.http(history+query,{cookie});
  const before=await (await fetchHistory(a)).text();
  assert.match(before,/甲批准 &lt;测试&gt;.*甲未解决.*甲等待报告|甲等待报告.*甲未解决.*甲批准 &lt;测试&gt;/s);
  assert.match(before,/历史时间缺失/);
  assert.doesNotMatch(before,/乙批准/);
  assert.equal((await fetchHistory(a,"?employee=2")).status,404);
  assert.equal((await fetchHistory(a,"?from=2026-02-31")).status,400);
  const filtered=await (await fetchHistory(a,"?employee=1&from=2026-11-01&through=2026-11-01")).text();
  assert.match(filtered,/甲批准 &lt;测试&gt;/);
  assert.doesNotMatch(filtered,/甲等待报告|甲未解决/);
  const rules = "employee=1&q=甲新";
  const detail = "/tasks/detail?" + new URLSearchParams({ anchor: unreviewed.anchor, history: rules });
  const summary = await (await app.http(detail, { cookie: a })).text();
  assert.match(summary, /href="\/conversations\/history\?employee=1&amp;q=%E7%94%B2%E6%96%B0">返回会话历史/);
  assert.equal((await app.http(detail, { cookie: b })).status, 404);
  assert.equal((await app.http("/tasks/detail?" + new URLSearchParams({
    anchor: unreviewed.anchor, history: "//outside.test"
  }), { cookie: a })).status, 400);
  const reviewed = await app.http("/tasks/review", { method: "POST", cookie: a,
    body: new URLSearchParams({ anchor: unreviewed.anchor, decision: "accepted", note: "", history: rules }) });
  assert.equal(reviewed.status, 303);
  const returnPage = await (await app.http(reviewed.headers.get("Location"), { cookie: a })).text();
  assert.match(returnPage, /href="\/conversations\/history\?employee=1&amp;q=%E7%94%B2%E6%96%B0">返回会话历史/);
  assert.equal((await apply(a,theirs.anchor,"archive","current")).status,404);
  assert.equal((await apply(a,returned.anchor,"archive","current")).status,409);
  assert.equal((await apply(a,pending.anchor,"archive","current")).status,409);
  for(const result of await Promise.all([
    apply(a,mine.anchor,"archive","current","甲批准"),apply(a,mine.anchor,"archive","current","甲批准")
  ])){
    assert.equal(result.status,303);
    assert.equal(new URL(result.headers.get("Location"),"http://fixture").searchParams.get("q"),"甲批准");
  }
  assert.doesNotMatch(await (await app.http("/conversations",{cookie:a})).text(),/甲批准/);
  assert.match(await (await app.http("/tasks",{cookie:a})).text(),/甲批准/);
  assert.match(await (await app.http("/tasks/detail?anchor="+mine.anchor,{cookie:a})).text(),/可信正文/);
  const archived=await (await fetchHistory(a,"?state=archived")).text();
  assert.match(archived,/甲批准 &lt;测试&gt;.*恢复/s);
  assert.doesNotMatch(archived,/甲未解决|乙批准/);
  assert.doesNotMatch(await (await fetchHistory(b,"?state=archived")).text(),/甲批准/);
  assert.equal((await apply(a,mine.anchor,"restore","archived")).status,303);
  assert.match(await (await app.http("/conversations",{cookie:a})).text(),/甲批准/);
  assert.match(await (await fetchHistory(a,"?state=archived")).text(),/没有匹配/);
  for (let index = 0; index < 101; index++) create(1, "甲等待报告", null);
  const first = await (await fetchHistory(a,"?employee=1&q=甲等待报告")).text();
  assert.doesNotMatch(first, new RegExp(pending.anchor));
  const previous = first.match(/href="([^"]+)">查看更早记录/)[1].replaceAll("&amp;", "&");
  const older = await (await app.http(previous,{cookie:a})).text();
  assert.match(older,new RegExp(pending.anchor));
  assert.match(older,/历史时间缺失/);
  assert.match(older,/返回第一页/);
  const cursor = new URL(previous,"http://fixture").searchParams.get("cursor");
  assert.equal((await fetchHistory(b,"?cursor="+cursor)).status,404);
  const refresh = await app.http("/tasks/refresh-report",{method:"POST",cookie:a,
    body:new URLSearchParams({anchor:pending.anchor,history:"employee=1&q=甲等待报告"})});
  assert.equal(refresh.status,404);
  assert.match(await refresh.text(),/href="\/conversations\/history\?employee=1&amp;q=[^"]+">返回会话历史/);
});

test("个人工单导出保留经原实例确认的停止和退回事实", async t => {
  const file=databaseFixture(t);
  const owner={username:"verified.export",displayName:"工单导出验证",password:randomBytes(18).toString("hex")};
  assert.equal(addAccount(file,owner).status,0);
  const store=openStore(file);
  t.after(()=>store.close());
  const bindingKey="verified-export";
  assert.equal(store.registerMember(owner.username,"employee","导出验证员工",bindingKey),true);
  const bridgeBinding=randomUUID();
  const expected=new Map();
  for(const state of ["stopped","handed-back","ended-without-result"]) {
    const {intent}=store.recordDispatchIntent(1,{
      memberId:1,requestId:randomUUID(),title:"工单归档验证 "+state,instruction:"记录已观察的结果"
    },{spaceId:1,memberId:1,generation:1,bindingKey,port:31001,expectedBinding:bridgeBinding});
    const receipt={intentId:intent.id,bindingGeneration:intent.bindingGeneration,
      attemptKey:intent.attemptKey,bridgeBinding};
    assert.equal(store.recordDispatchAcceptance(1,receipt),"recorded");
    assert.equal(store.recordDispatchTerminalObservation(1,receipt,state,1700000000000),true);
    expected.set(store.conversationsForSpace(1).find(row=>row.title==="工单归档验证 "+state).anchor,state);
  }
  const app=await start(t,file);
  const cookie=readCookie(await app.login(owner));
  const download=await app.http("/exports",{method:"POST",cookie});
  assert.equal(download.status,200);
  const {records}=await download.json();
  assert.equal(records.length,3);
  assert.equal(expected.size,3);
  for(const record of records) {
    assert.equal(record.status,"accepted"); // Receipt is still valid; execution ended afterwards.
    assert.deepEqual(record.terminal,{state:expected.get(record.reference),observedAt:1700000000000});
  }
});
