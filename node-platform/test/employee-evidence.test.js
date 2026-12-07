import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { createPlatformServer } from "../src/server.js";

test("employee evidence recovery retries the same validated filter", async t => {
  const principal = { accountId: 1, spaceId: 7, username: "owner", displayName: "Owner" };
  const requests = [];
  t.mock.method(console, "error", () => {});
  const server = createPlatformServer({
    principalForSession: () => principal,
    employeeEvidenceForSpace(spaceId, employee) {
      requests.push([spaceId, employee]);
      if (requests.length === 1) throw new Error("fixture failure");
      return { roster: [{ id: 3, name: "Employee" }], employee, totals: [], samples: [] };
    }
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server.listen(0, "127.0.0.1"), "listening");
  const port = server.address().port;
  const origin = "http://127.0.0.1:" + port;
  const headers = { Cookie: "dep_node_session_" + port + "=" + randomBytes(32).toString("base64url") };
  const fail = await fetch(origin + "/team/evidence?employee=3", { headers });
  assert.equal(fail.status, 503);
  const link = (await fail.text()).match(/href="([^"]+)">重新打开员工证据/)[1];
  assert.equal(link, "/team/evidence?employee=3");
  const retry = await fetch(origin + link, { headers });
  assert.equal(retry.status, 200);
  assert.match(await retry.text(), /value="3" selected/);
  assert.deepEqual(requests, [[7, 3], [7, 3]]);
});
