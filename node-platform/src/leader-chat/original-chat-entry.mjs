import { createServer, request } from 'node:http';

import { LEADER_CHAT_PATH } from './original-chat-api.mjs';
const hop=['connection','keep-alive','proxy-authenticate','proxy-authorization',
  'proxy-connection','te','trailer','transfer-encoding','upgrade'];
const portOk=p=>Number.isInteger(p)&&p>0&&p<=65535;
const originOk=v=>typeof v==='string'&&URL.canParse(v)&&/^https?:\/\//.test(v)&&new URL(v).origin===v;

function clean(headers){
  const drop=new Set(hop);
  for(const v of String(headers.connection??'').split(','))drop.add(v.trim().toLowerCase());
  const picked={};
  for(const [key,value] of Object.entries(headers)){
    if(!drop.has(key) && value!==undefined)picked[key]=value;
  }
  return picked;
}

function decision(method,target,contextPath,enabled){
  if(typeof target!=='string'||!target.startsWith('/')||target.startsWith('//')||target.includes('#')){
    return {error:400};
  }
  const path=target.split('?',1)[0];
  // Keep noncanonical application paths from being interpreted differently by the two servers.
  if(/[%\\]/.test(path)||path.includes('//')||path.split('/').some(p=>p==='.'||p==='..')){
    return {error:400};
  }
  const api=contextPath+'/api';
  if(path!==contextPath&&!path.startsWith(contextPath+'/'))return {error:404};
  if(path===api||path.startsWith(api+'/')){
    if(path.includes(';'))return {error:400};
    if(path===api+'/internal'||path.startsWith(api+'/internal/'))return {error:404};
  }
  const chat=contextPath+LEADER_CHAT_PATH;
  if(enabled&&(path===chat||path===chat+'/')){
    if(target!==chat)return {error:400};
    if(method!=='GET'&&method!=='POST')return {error:405};
    return {chat:true};
  }
  return {path:target};
}

export function createOriginalChatEntry({javaPort,contextPath,publicOrigin,chat,timeoutMs=8000}){
  if(!portOk(javaPort)||
    typeof contextPath!=='string'||!/^\/[A-Za-z0-9_-]+$/.test(contextPath)||!originOk(publicOrigin)||
    (chat!==undefined&&typeof chat!=='function')||!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>30000){
    throw new TypeError('Invalid local original chat entry configuration');
  }
  const canonical=new URL(publicOrigin);
  return createServer({requestTimeout:20000,headersTimeout:6000,maxHeaderSize:16*1024},(req,res)=>{
    function fail(status,msg){
      if(res.destroyed)return;
      if(res.headersSent){res.destroy();return;}
      res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        Connection:'close',...(status===405?{Allow:'GET, POST'}:{})});
      res.end(JSON.stringify({code:status,msg,data:null}));
    }
    if(req.headers.host!==canonical.host){
      fail(421,'请求入口不匹配');req.resume();return;
    }
    const route=decision(req.method,req.url,contextPath,Boolean(chat));
    if(route.error){fail(route.error,'该接口不接受此请求');req.resume();return;}

    if(route.chat){
      // Match the public path here; dispatch locally, without a second HTTP listener.
      Promise.resolve().then(()=>chat(req,res)).catch(()=>{
        fail(503,'Leader chat is temporarily unavailable.');req.resume();
      });
      return;
    }

    const headers=clean(req.headers);
    headers.host=canonical.host;
    for(const k of Object.keys(headers)){
      if(k==='forwarded'||k.startsWith('x-forwarded-')||k==='x-real-ip')delete headers[k];
    }

    const upstream=request({hostname:'127.0.0.1',port:javaPort,
      method:req.method,path:route.path,headers,agent:false,signal:AbortSignal.timeout(timeoutMs)},incoming=>{
      if(res.destroyed){incoming.destroy();return;}
      res.writeHead(incoming.statusCode,clean(incoming.headers));
      incoming.once('error',()=>res.destroy());
      incoming.pipe(res);
    });
    // A write is never retried or rerouted to the Java work-order behavior.
    upstream.once('error',()=>{fail(503,'服务暂不可用，请稍后重试');req.resume();});
    req.once('error',()=>upstream.destroy());
    res.once('close',()=>{if(!res.writableFinished)upstream.destroy();});
    req.pipe(upstream);
  });
}
