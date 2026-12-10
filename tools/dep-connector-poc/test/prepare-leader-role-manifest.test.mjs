import test from "node:test";
import assert from "node:assert/strict";
import { prepareLeaderManifest } from "../prepare-leader-role-manifest.mjs";

const existing = () => ({
  version: 1, defaultInstance: "dep", env: { UNRELATED: "unchanged" },
  agents: [{ id: "dep", scheduler: "workers", model: "gpt-6.1-terra",
    ovConfig: "/runtime/private/ovcli.conf", dataDir: "/runtime/data",
    externalConnectors: [{ id: "dep", prompt: "/dep-tools/previous.md" }] }],
});
test("same daemon and OV identity, set Sol/medium and trusted role instructions", () => {
  const input = existing(), copy = structuredClone(input);
  const staged = prepareLeaderManifest(input);
  assert.deepEqual(input, copy);
  assert.equal(staged.agents.length, 1);
  assert.equal(staged.agents[0].ovConfig, input.agents[0].ovConfig);
  assert.equal(staged.agents[0].dataDir, input.agents[0].dataDir);
  assert.equal(staged.agents[0].externalConnectors[0].prompt, "/dep-tools/connector-prompt.md");
  assert.equal(staged.agents[0].model, "gpt-6.2-sol");
  assert.equal(staged.env.FALLBACK_MODEL, "gpt-6.2-sol");
  assert.equal(staged.env.OV_SUPERAGENT_CODEX_EFFORT, "medium");
});
test("reject unrelated connectors, shared identities, and out-of-mount prompt paths", () => {
  const input = existing();
  input.agents[0].connectors = ["dingtalk"];
  assert.throws(() => prepareLeaderManifest(input));
  assert.throws(() => prepareLeaderManifest(existing(), "/dep-tools/../outside.md"));
  const other = existing(); other.agents.push({ id: "not-dep" });
  assert.throws(() => prepareLeaderManifest(other));
  const noOv = existing(); delete noOv.agents[0].ovConfig;
  assert.throws(() => prepareLeaderManifest(noOv));
});
