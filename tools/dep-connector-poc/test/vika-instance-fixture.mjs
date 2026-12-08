import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const bridgeDir = fileURLToPath(new URL("../", import.meta.url));
const fixtureHandshake = `
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id == null) continue;
  const result = method === "thread/start" || method === "thread/resume"
    ? { thread: { id: "fixture-thread" } } : method === "model/list" ? { data: [] } : {};
  console.log(JSON.stringify({ id, result }));
}
`;

async function reservePort() {
  const listener = createServer();
  await once(listener.listen(0, "127.0.0.1"), "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitReady(request, processState, accept, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !processState.closed) {
    const value = await request().then(res => res.json()).catch(() => null);
    if (value && accept(value)) return value;
    await delay(125);
  }
  throw new Error(label + " did not become ready");
}

function health(port, token) {
  return fetch("http://127.0.0.1:" + port + "/health", {
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal: AbortSignal.timeout(750), redirect: "error",
  });
}

export async function withVikaFixture(upstream, run) {
  const root = await mkdtemp(join(tmpdir(), "dep-vika-test-"));
  const processes = [];
  async function launch(entry, env) {
    const child = spawn(process.execPath, [entry], { cwd: env.HOME, env, stdio: ["ignore", "inherit", "inherit"] });
    const state = { closed: false, stop };
    const finished = new Promise(resolve => child.once("close", () => {
      state.closed = true;
      resolve();
    }));
    async function stop() {
      if (state.closed) return;
      child.kill("SIGTERM");
      const fallback = setTimeout(() => child.kill("SIGKILL"), 3500);
      try { await finished; } finally { clearTimeout(fallback); }
    }
    processes.push(state);
    await once(child, "spawn");
    return state;
  }

  async function instance(id, modelSource = () => fixtureHandshake) {
    assert.match(id, /^[a-z][a-z0-9]{0,15}$/);
    const home = join(root, id);
    await mkdir(home, { mode: 0o700 });
    const dataDir = join(home, "data"), workspace = join(home, "work");
    const ovConfig = join(home, "ov.json"), manifest = join(home, "config.json");
    const fixture = join(home, "fixture.mjs");
    await Promise.all([mkdir(dataDir), mkdir(workspace),
      writeFile(ovConfig, JSON.stringify({ url: "http://127.0.0.1:1" })),
      writeFile(fixture, "#!" + process.execPath + "\n" + modelSource({ home, upstream }), { mode: 0o700 })]);
    const port = await reservePort();
    await writeFile(manifest, JSON.stringify({ version: 1, defaultInstance: id,
      env: { OV_SUPERAGENT_DRY_RUN: "false", CODEX_BIN: fixture }, agents: [{
        id, displayName: id, channel: "dep", connectors: ["dep"], port, dataDir, workspace,
        ovConfig, ovAutoRecall: false, scheduler: "workers", model: "codex",
        externalConnectors: [{ id: "dep", command: process.execPath,
          args: [join(bridgeDir, "connector.mjs")], prompt: join(bridgeDir, "connector-prompt.md") }]
      }] }));
    const env = { PATH: process.env.PATH, HOME: home, OV_SUPERAGENT_CONFIG: manifest };
    const daemon = await launch(join(upstream, "packages/daemon/src/main.mjs"), env);
    await waitReady(() => health(port), daemon, x => x.connectors?.dep?.running === true, "Connector " + id);
    assert.ok((await stat(join(dataDir, "actions.sock"))).isSocket());
    const bridgePort = await reservePort(), token = randomBytes(32).toString("hex"), binding = randomUUID();
    await writeFile(join(dataDir, ".dep-binding-id"), binding + "\n", { mode: 0o600, flag: "wx" });
    const bridge = await launch(join(bridgeDir, "platform-bridge.mjs"), { ...env, DEP_RUNTIME_DATA: dataDir,
      DEP_BRIDGE_PORT: String(bridgePort), DEP_BRIDGE_TOKEN: token, DEP_ENGINE_URL: "http://127.0.0.1:" + port });
    await waitReady(() => health(bridgePort, token), bridge, x => x.ready === true && x.binding === binding,
      "Bridge " + id);
    return { id, dataDir, workspace, token, binding, bridgePort,
      health: () => health(bridgePort, token), stopDaemon: daemon.stop };
  }

  try { return await run({ root, instance }); }
  finally {
    // Stop in reverse order: each bridge before its daemon.
    for (const state of processes.reverse()) await state.stop();
    await rm(root, { recursive: true, force: true });
  }
}
