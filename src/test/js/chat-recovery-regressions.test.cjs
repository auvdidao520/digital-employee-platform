const assert = require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {resolve}=require("node:path");
const {test}=require("node:test");
const {createContext,runInContext}=require("node:vm");
const jsp=readFileSync(resolve(__dirname,"../../main/webapp/WEB-INF/views/chat.jsp"),"utf8");
function slice(start,end) {
  const i=jsp.indexOf(start), j=jsp.indexOf(end,i);
  assert.ok(i>=0&&j>i);
  return jsp.slice(i,j);
}
function pending() {let send;const promise=new Promise(r=>{send=r;});return {promise,send};}
const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222";
const item=(id,name)=>({id,name,size:4});
const ok=files=>({ok:true,status:200,json:async()=>({files})});
function attachmentPage(responses) {
  const nodes=new Map();
  function element() {return {hidden:true,disabled:false,files:[],children:[],listeners:{},textContent:"",
    append(...parts){this.children.push(...parts);}, replaceChildren(...parts){this.children=parts;},
    setAttribute(){}, addEventListener(event,fn){this.listeners[event]=fn;}};}
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const context=createContext({CTX:"/dep",homeMode:true,pendingLabel:"", URL,
    fetch:async()=>{let r=responses.shift();if(r instanceof Error)throw r;return r;},
    document:{getElementById:get,createElement:element},FormData:class {append(){}},composerInput:{focus(){}}
  });
  runInContext(slice("const attachmentPick =","function changeComposerScope("),context);
  return {get,context};
}
test("confirmed upload remains successful even if refresh of the file list fails",async()=>{
  const p=attachmentPage([{ok:true,status:201,json:async()=>({id:A})},Error("list offline")]);
  const input=p.get("chatAttachmentInput");
  input.files=[{name:"hello.txt",size:4}];
  await input.listeners.change();
  const m=p.get("chatAttachmentStatus").textContent;
  assert.match(m,/已保存/);
  assert.doesNotMatch(m,/上传状态未确认/);
});
test("a slower file list cannot overwrite a newer listing",async()=>{
  const one=pending();
  const p=attachmentPage([one.promise,ok([item(B,"new.txt")])]);
  const first=p.context.updateAttachmentList();
  await p.context.updateAttachmentList();
  one.send(ok([item(A,"old.txt")]));
  await first;
  assert.equal(p.get("chatAttachmentFiles").children[0].children[0].textContent,"new.txt");
});
test("revoked file access clears earlier files and disables the picker",async()=>{
  const p=attachmentPage([ok([item(A,"old.txt")]),{ok:false,status:403,json:async()=>({code:403})}]);
  await p.context.updateAttachmentList();
  assert.equal(p.get("chatAttachmentPick").hidden,false);
  p.context.selectChatAttachment(item(A,"old.txt"));
  await p.context.updateAttachmentList();
  assert.equal(p.get("chatAttachmentPick").hidden,true);
  assert.equal(p.get("chatAttachmentInput").disabled,true);
  assert.equal(p.get("chatAttachmentFiles").children.length,0);
  assert.equal(p.get("chatAttachmentSelection").hidden,true);
});
test("an unavailable work-order list does not stop the main chat from starting",async()=>{
  let home=false;
  const context=createContext({
    URLSearchParams,location:{search:""},
    refreshTickets:async()=>{throw Error("tickets offline");},
    showHome:()=>{home=true;},toast(){},renderTickets(){},legacyOrdersUnavailable:false
  });
  runInContext(slice("async function loadSessions(","function showHome()"),context);
  await context.loadSessions();
  assert.equal(home,true);
});
test("failed submission removes optimistic bubbles even when history cannot reload",async()=>{
  const bubbles=[];
  const input={value:"draft"};
  const context=createContext({
    homeMode:true,pendingLabel:"",selectedAttachment:null,attachmentRemove:{},
    composerInput:input,
    document:{getElementById:()=>({disabled:false}),querySelector:()=>null},
    updateLeaderStatus(){},textMessage:()=>"<div>sent</div>",leaderMessageText:x=>x,waitingMessage:()=>"<div>waiting</div>",
    appendBubble(value){const node={value,removed:false,remove(){this.removed=true;}};bubbles.push(node);return node;},
    requestFor:async()=> "id", api:async()=>{throw Error("rejected");},
    clearRequest(){},restoreComposerDraft(_scope,value){input.value=value;},
    toast(){},refreshHomeHistory(){/* history request is also offline */}
  });
  runInContext(slice("async function sendComment()","/* 打开任务时"),context);
  await context.sendComment();
  assert.equal(input.value,"draft");
  assert.equal(bubbles.filter(b=>!b.removed).length,0);
});


test("first attachment list 503 shows temporary unavailable with retry and recovers",async()=>{
  const p=attachmentPage([{ok:false,status:503,json:async()=>({code:503})},ok([item(A,"hello.txt")])]);
  assert.equal(await p.context.updateAttachmentList(),false);
  assert.equal(p.get("chatAttachmentArea").hidden,false);
  assert.equal(p.get("chatAttachmentPick").hidden,true);
  assert.equal(p.get("chatAttachmentInput").disabled,true);
  assert.match(p.get("chatAttachmentStatus").textContent,/附件暂时不可用/);
  assert.equal(p.get("chatAttachmentRetry").hidden,false);
  await p.get("chatAttachmentRetry").listeners.click();
  assert.equal(p.get("chatAttachmentPick").hidden,false);
  assert.equal(p.get("chatAttachmentRetry").hidden,true);
  assert.equal(p.get("chatAttachmentStatus").textContent,"");
});

test("first attachment list network failure shows temporary unavailable with retry",async()=>{
  const p=attachmentPage([Error("offline")]);
  assert.equal(await p.context.updateAttachmentList(),false);
  assert.equal(p.get("chatAttachmentArea").hidden,false);
  assert.equal(p.get("chatAttachmentPick").hidden,true);
  assert.match(p.get("chatAttachmentStatus").textContent,/附件暂时不可用/);
  assert.equal(p.get("chatAttachmentRetry").hidden,false);
});

test("attachment service not enabled stays hidden without retry",async()=>{
  const p=attachmentPage([{ok:false,status:404,json:async()=>({code:404})}]);
  assert.equal(await p.context.updateAttachmentList(),false);
  assert.equal(p.get("chatAttachmentArea").hidden,true);
  assert.equal(p.get("chatAttachmentPick").hidden,true);
  assert.equal(p.get("chatAttachmentRetry").hidden,true);
  assert.equal(p.get("chatAttachmentStatus").textContent,"");
});

test("undelivered leader turn exposes retry with its original request id",()=>{
  const context=createContext({
    CTX:"/dep",esc:value=>String(value),badge:value=>"<span>"+value+"</span>",
    nativeOrderKey:()=>"",markdownMessage:(text,author,after="")=>"<div>"+text+after+"</div>"
  });
  runInContext(slice("function leaderTurn(","function markdownMessage("),context);
  const html=context.leaderTurn({status:"undelivered",requestId:"original-1",assistant:"未送达",assistantMarkdown:null});
  assert.match(html,/data-undelivered-retry="original-1"/);
  assert.doesNotMatch(context.leaderTurn({status:"complete",requestId:"done-1",assistant:"完成",assistantMarkdown:"完成"}),
    /data-undelivered-retry/);
});

test("retrying undelivered turn reuses original body attachment and request id",async()=>{
  const calls=[],toasts=[];
  const attachmentId="11111111-1111-4111-8111-111111111111";
  const context=createContext({
    pendingLabel:"",homeMode:true,attachmentId:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    undeliveredTurns:new Map([["original-1",{status:"undelivered",requestId:"original-1",
      user:"原正文",attachmentId,attachmentName:"原附件.txt"}]]),
    retryingUndelivered:new Set(),
    api:async(path,options)=>{calls.push({path,options});return "ok";},
    toast:message=>toasts.push(message),refreshHomeHistory(){}
  });
  runInContext(slice("async function retryUndelivered(","function appendBubble("),context);
  await context.retryUndelivered("original-1",{disabled:false});
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,"/api/chat/leader");
  assert.deepEqual(JSON.parse(calls[0].options.body),
    {text:"原正文",attachmentId,requestId:"original-1"});
  assert.match(toasts[0],/已重新送达/);
});

test("undelivered turn without original attachment reference is not resent without it",async()=>{
  let calls=0;const toasts=[];
  const context=createContext({
    pendingLabel:"",homeMode:true,attachmentId:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    undeliveredTurns:new Map([["original-2",{status:"undelivered",requestId:"original-2",
      user:"原正文",attachmentName:"原附件.txt"}]]),
    retryingUndelivered:new Set(),
    api:async()=>{calls++;},toast:message=>toasts.push(message),refreshHomeHistory(){}
  });
  runInContext(slice("async function retryUndelivered(","function appendBubble("),context);
  await context.retryUndelivered("original-2",{disabled:false});
  assert.equal(calls,0);
  assert.match(toasts[0],/原附件/);
});
