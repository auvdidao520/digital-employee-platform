import { createInterface } from "node:readline";

export function mcpToolResult(value, error = false) {
  return {content:[{type:"text",text:JSON.stringify(value)}],...(error?{isError:true}:{})};
}

export async function serveStdioTools({name,tools,invoke,maxLength=65536}) {
  const output = value => process.stdout.write(JSON.stringify(value)+"\n");
  async function handle(request) {
    switch (request.method) {
      case "initialize": return {
        protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name,version:"1.0.0"}
      };
      case "ping":return {};
      case "tools/list":return {tools};
      case "tools/call":return invoke(request.params?.name,request.params?.arguments);
      default:throw Object.assign(new Error("Method not found"),{code:-32601});
    }
  }
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    let message;
    try { if(line.length>maxLength)throw Error();message=JSON.parse(line); }
    catch { output({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid JSON message"}});continue; }
    if(message?.jsonrpc!=="2.0"||!Object.hasOwn(message,"id"))continue;
    try { output({jsonrpc:"2.0",id:message.id,result:await handle(message)}); }
    catch(error) { output({jsonrpc:"2.0",id:message.id,error:{code:error.code||-32603,message:"Unsupported or unavailable operation"}}); }
  }
}
