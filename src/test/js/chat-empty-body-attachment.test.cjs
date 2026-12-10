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
const attachment={id:"11111111-1111-4111-8111-111111111111",name:"hello.txt"};
function page({value,selected}) {
  const toasts=[],calls=[];let focused=0,cleared=null;
  const input={value,focus(){focused++;}};
  const context=createContext({
    homeMode:true,pendingLabel:"",selectedAttachment:selected,attachmentRemove:{},
    composerInput:input,
    document:{getElementById:()=>({disabled:false}),querySelector:()=>null},
    updateLeaderStatus(){},textMessage:()=>"<div>sent</div>",
    leaderMessageText:(text,name)=>name?text+"\n附件："+name:text,
    waitingMessage:()=>"<div>waiting</div>",
    appendBubble:()=>({remove(){}}),
    requestFor:async()=>"request-1",
    api:async(path,options)=>{calls.push({path,options});},
    clearRequest(){},restoreComposerDraft(_scope,draft){input.value=draft;},
    selectChatAttachment(file){cleared=file;context.selectedAttachment=file;},
    toast:message=>toasts.push(message),refreshHomeHistory(){}
  });
  runInContext(slice("async function sendComment()","/* 打开任务时"),context);
  return {context,input,toasts,calls,get focused(){return focused;},get cleared(){return cleared;}};
}

test("empty body with a selected attachment prompts for text and keeps the attachment",async()=>{
  const p=page({value:"  ",selected:attachment});
  await p.context.sendComment();
  assert.equal(p.calls.length,0);
  assert.equal(p.toasts.length,1);
  assert.match(p.toasts[0],/还需输入.*文字/);
  assert.match(p.toasts[0],/附件会保留/);
  assert.equal(p.focused,1);
  assert.equal(p.context.selectedAttachment,attachment);
  assert.equal(p.input.value,"  ");
});

test("empty body without an attachment stays silent",async()=>{
  const p=page({value:"",selected:null});
  await p.context.sendComment();
  assert.equal(p.calls.length,0);
  assert.equal(p.toasts.length,0);
});

test("text with a selected attachment still sends the attachment id",async()=>{
  const p=page({value:"请读这个附件",selected:attachment});
  await p.context.sendComment();
  assert.equal(p.calls.length,1);
  assert.equal(p.calls[0].path,"/api/chat/leader");
  assert.deepEqual(JSON.parse(p.calls[0].options.body),
    {text:"请读这个附件",attachmentId:attachment.id,requestId:"request-1"});
  assert.equal(p.cleared,null);
});
