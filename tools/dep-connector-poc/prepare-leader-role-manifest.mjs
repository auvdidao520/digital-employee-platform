import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isAbsolute, posix, resolve } from "node:path";

const SOL = "gpt-6.2-sol";

/**
 * Build a candidate for the existing, single-purpose platform leader.
 * Inputs are operator-owned deployment files, not browser fields.
 * Never changes a running Vika, credentials, memory, or the source manifest.
 */
export function prepareLeaderManifest(input, prompt = "/dep-tools/connector-prompt.md") {
  if (!input || typeof input !== "object" || input.defaultInstance !== "dep" ||
      !Array.isArray(input.agents) || input.agents.length !== 1) {
    throw new Error("Expected the existing one-agent platform manifest");
  }
  if (typeof prompt !== "string" || !posix.isAbsolute(prompt) || posix.normalize(prompt) !== prompt ||
      !prompt.startsWith("/dep-tools/") || !prompt.endsWith(".md")) {
    throw new Error("Expected an absolute prompt path inside the existing dep mount");
  }
  const result = structuredClone(input);
  const [agent] = result.agents;
  if (agent.id !== "dep" || agent.scheduler !== "workers" ||
      typeof agent.ovConfig !== "string" || !posix.isAbsolute(agent.ovConfig) ||
      !Array.isArray(agent.externalConnectors) || agent.externalConnectors.length !== 1 ||
      agent.externalConnectors[0]?.id !== "dep" ||
      (agent.connectors ?? []).some(name => name !== "dep")) {
    throw new Error("Expected the existing dep-only worker instance and its own OV config");
  }
  agent.model = SOL;
  agent.primaryRuntime = "codex";
  agent.fallbackRuntime = "codex";
  agent.externalConnectors[0].prompt = prompt;
  result.env = {
    ...result.env,
    OV_SUPERAGENT_CODEX_EFFORT: "medium",
    FALLBACK_MODEL: SOL,
    OV_SUPERAGENT_FALLBACK_RUNTIME: "codex",
  };
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output || !isAbsolute(input) || !isAbsolute(output) || resolve(input) === resolve(output)) {
    throw new Error("Pass the existing manifest and a different, private candidate file as absolute paths");
  }
  const candidate = prepareLeaderManifest(JSON.parse(readFileSync(input, "utf8")));
  writeFileSync(output, JSON.stringify(candidate, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Candidate saved; no service started");
}
