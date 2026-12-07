import { createInterface } from "node:readline";
import { requestLoopbackJson } from "../../node-platform/src/loopback-json.js";

const port = Number(process.env.DEP_LEADER_TOOL_PORT);
const token = process.env.DEP_LEADER_TOOL_TOKEN;
if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== "string" ||
    !/^[A-Za-z0-9._~-]{32,256}$/.test(token)) {
  process.stderr.write("Leader MCP needs an authorized loopback configuration.\n");
  process.exitCode = 1;
} else {
  const tools = [{
    name: "list_employees",
    description: "Read the current leader space's employee names and their dispatch eligibility. Does not send work.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }];
  const output = value => process.stdout.write(JSON.stringify(value) + "\n");
  function toolResult(value, error = false) {
    return { content: [{ type: "text", text: JSON.stringify(value) }], ...(error ? { isError: true } : {}) };
  }

  async function handle(message) {
    switch (message.method) {
      case "initialize":
        return { protocolVersion: "2025-03-26", capabilities: { tools: {} },
          serverInfo: { name: "dep-leader-readonly", version: "1.0.0" } };
      case "ping": return {};
      case "tools/list": return { tools };
      case "tools/call": {
        const args = message.params?.arguments;
        if (message.params?.name !== "list_employees" || (args !== undefined &&
            (!args || Array.isArray(args) || typeof args !== "object" || Object.keys(args).length))) {
          return toolResult({ error: "该工具不接受任意空间或实例参数" }, true);
        }
        const response = await requestLoopbackJson(port, "/api/leader/employees", { Authorization: "Bearer " + token },
          { timeoutMs: 2500, maxBytes: 256 * 1024 });
        return response.status === 200 && Array.isArray(response.value?.employees)
          ? toolResult({ employees: response.value.employees }) : toolResult({ error: "无法读取当前领导空间的员工" }, true);
      }
      default: throw Object.assign(new Error("Method not found"), { code: -32601 });
    }
  }

  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message;
    try { if (line.length > 65_536) throw Error(); message = JSON.parse(line); }
    catch { output({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON message" } }); continue; }
    if (message?.jsonrpc !== "2.0" || !Object.hasOwn(message, "id")) continue;
    try { output({ jsonrpc: "2.0", id: message.id, result: await handle(message) }); }
    catch (error) { output({ jsonrpc: "2.0", id: message.id, error: { code: error.code || -32603, message: "Unsupported or unavailable operation" } }); }
  }
}
