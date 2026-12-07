import { createInterface } from "node:readline";
import { requestLoopbackJson } from "../../node-platform/src/loopback-json.js";

const port = Number(process.env.DEP_LEADER_TOOL_PORT);
const token = process.env.DEP_LEADER_TOOL_TOKEN;
const planToken = process.env.DEP_LEADER_PLAN_TOOL_TOKEN;
const tokenPattern = /^[A-Za-z0-9._~-]{32,256}(?![\s\S])/;
const emptySchema = { type:"object", properties:{}, additionalProperties:false };
if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== "string" ||
    !tokenPattern.test(token) || (planToken !== undefined && (!tokenPattern.test(planToken) || planToken === token))) {
  process.stderr.write("Leader MCP needs an authorized loopback configuration.\n");
  process.exitCode = 1;
} else {
  const toolsByName = new Map([
    ["list_employees", { path:"/api/leader/employees", field:"employees", validate:Array.isArray,
      description:"Read the current leader space's employee names and dispatch eligibility. Does not send work." }],
    ["get_dispatch_summary", { path:"/api/leader/summary", field:"summary",
      validate: value => value && typeof value === "object" && Array.isArray(value.employees),
      description:"Summarize verified dispatch, report and owner-review counts for this leader's space; use tasksPath to direct the user to the task board. No body, attachments or write access." }]
  ]);
  if (planToken !== undefined) {
    toolsByName.set("list_assignment_goals", {
      path:"/api/leader/plans", field:"goals", validate:Array.isArray, token:planToken,
      description:"List this owner's recent delegation goals. Goals belong only to the current leader space."
    });
    toolsByName.set("propose_assignment", {
      path:"/api/leader/plans", field:"version", validate:Number.isSafeInteger, token:planToken, write:true,
      description:"Propose bounded employee steps for an existing owner goal. Never sends work; the owner must approve the exact plan.",
      inputSchema:{type:"object",properties:{
        id:{type:"string",description:"An existing goal ID returned by list_assignment_goals"},
        steps:{type:"array",minItems:1,maxItems:8,items:{type:"object",properties:{
          id:{type:"string",description:"Unique lowercase step key, e.g. research"},
          employee:{type:"integer",minimum:1,description:"An eligible employee ID returned by list_employees"},
          text:{type:"string",minLength:1,maxLength:6000},
          dependsOn:{type:"array",maxItems:8,items:{type:"string"}}
        },required:["id","employee","text","dependsOn"],additionalProperties:false}}
      },required:["id","steps"],additionalProperties:false}
    });
  }
  if (planToken !== undefined) {
    toolsByName.set("get_assignments", {
      path:"/api/leader/plans", field:"goal", validate:value => Array.isArray(value?.steps), token:planToken,
      description:"Read a current-space goal, the exact employee delivery evidence, and bounded reference summaries (not instructions).",
      query:true,
      inputSchema:{type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false}
    });
    toolsByName.set("refresh_assignment_report", {
      path:"/api/leader/plans/report",field:"state",token:planToken,write:true,stepArgument:true,
      validate:value=>typeof value==="string",
      description:"Read the actual original work-order report status without sending or repeating work. Then use get_assignments to read the verified reference summary.",
      inputSchema:{type:"object",properties:{id:{type:"string"},step:{type:"string"}},required:["id","step"],additionalProperties:false}
    });
    toolsByName.set("assign_employee", {
      path:"/api/leader/plans/dispatch", field:"state", token:planToken, write:true, stepArgument:true, longTimeout:true,
      validate:value => ["accepted","reported","ended"].includes(value),
      description:"Send one fixed, owner-approved step to its original employee. No drafting or alternate target; an accepted receipt is not a finished report.",
      inputSchema:{type:"object",properties:{id:{type:"string"},step:{type:"string"}},required:["id","step"],additionalProperties:false}
    });
  }
  const tools = [...toolsByName].map(([name,{description,inputSchema = emptySchema}])=>({
    name,description,inputSchema
  }));
  const output = value => process.stdout.write(JSON.stringify(value) + "\n");
  function toolResult(value, error = false) {
    return { content: [{ type: "text", text: JSON.stringify(value) }], ...(error ? { isError: true } : {}) };
  }

  async function handle(message) {
    switch (message.method) {
      case "initialize":
        return { protocolVersion: "2025-03-26", capabilities: { tools: {} },
          serverInfo: { name: planToken === undefined ? "dep-leader-readonly" : "dep-leader-planning", version: "1.0.0" } };
      case "ping": return {};
      case "tools/list": return { tools };
      case "tools/call": {
        const args = message.params?.arguments;
        const tool = toolsByName.get(message.params?.name);
        const validObject = args !== null && typeof args === "object" && !Array.isArray(args);
        function validArgs() {
          if (tool.query || tool.write) {
            if (!validObject || !/^[a-f0-9-]{36}$/.test(args.id)) return false;
            const keys = Object.keys(args);
            if (tool.query) return keys.length === 1;
            return keys.length === 2 && (tool.stepArgument ? typeof args.step === "string" : Array.isArray(args.steps));
          }
          return args === undefined || (validObject && Object.keys(args).length === 0);
        }
        if (!tool || !validArgs()) return toolResult({ error: "该工具不接受任意空间或实例参数" }, true);
        const headers = { Authorization: "Bearer " + (tool.token ?? token) };
        if (tool.write) headers.Origin = "http://127.0.0.1:" + port;
        const path = tool.query ? tool.path + "?id=" + encodeURIComponent(args.id) : tool.path;
        const response = await requestLoopbackJson(port, path, headers, {
          timeoutMs:tool.longTimeout ? 8500 : 4000,maxBytes:256 * 1024,body:tool.write ? JSON.stringify(args) : undefined
        });
        const value = response.value?.[tool.field];
        return response.status === 200 && tool.validate(value) ? toolResult({ [tool.field]:value }) :
          toolResult({ error: "无法读取当前领导空间" }, true);
      }
      default: throw Object.assign(new Error("Method not found"), { code: -32601 });
    }
  }

  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let message;
    try { if (line.length > (planToken === undefined ? 65_536 : 300 * 1024)) throw Error(); message = JSON.parse(line); }
    catch { output({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON message" } }); continue; }
    if (message?.jsonrpc !== "2.0" || !Object.hasOwn(message, "id")) continue;
    try { output({ jsonrpc: "2.0", id: message.id, result: await handle(message) }); }
    catch (error) { output({ jsonrpc: "2.0", id: message.id, error: { code: error.code || -32603, message: "Unsupported or unavailable operation" } }); }
  }
}
