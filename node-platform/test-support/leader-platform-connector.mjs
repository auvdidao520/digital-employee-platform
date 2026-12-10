import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const entry=fileURLToPath(new URL('../../tools/dep-connector-poc/connector.mjs',import.meta.url));
export async function withPlatformConnector(dir,{reemitMs=0}={},run){
  const c=spawn(process.execPath,[entry],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,DEP_STATE_DIR:dir,
      DEP_CONNECTOR_NAME:'dep',DEP_POLL_MS:'25',DEP_REEMIT_MS:String(reemitMs)}});
  let error,stderr='';
  const outputs=[];
  const lines=createInterface({input:c.stdout});
  c.on('error',e=>{error=e;});
  c.stdin.on('error',e=>{error=e;});
  c.stderr.setEncoding('utf8').on('data',s=>{stderr=(stderr+s).slice(-1800);});
  lines.on('line',line=>{
    try {
      if(outputs.length>=400)throw new Error('Unexpected connector output volume');
      outputs.push(JSON.parse(line));
    } catch(e){error=e;}
  });
  const exit=new Promise(resolve=>c.once('close',(code,signal)=>resolve({code,signal})));
  const request=(id,operation)=>JSON.stringify({protocol_version:'0.2',type:'REQUEST',id,operation})+'\n';
  async function collect(fn, min=1){
    for(let i=0;i<120;i++){
      if(error)throw error;
      const xs=outputs.filter(fn);
      if(xs.length>=min)return xs;
      if(c.exitCode!==null)throw new Error('Connector exited: '+stderr);
      await delay(25);
    }
    throw new Error('Connector did not produce expected output: '+stderr);
  }
  try {
    c.stdin.write(request('test-start','start'));
    const result=await run({collect,outputs});
    c.stdin.end(request('test-stop','stop'));
    const timer=setTimeout(()=>c.kill(),3500);
    try {
      const {code,signal}=await exit;
      if(error||code!==0)throw error??new Error('Connector exited: '+code+' '+signal+' '+stderr);
    } finally {clearTimeout(timer);}
    return result;
  } finally {
    if(c.exitCode===null&&c.signalCode===null){c.kill();await exit;}
    lines.close();
  }
}
