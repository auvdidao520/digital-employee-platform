const assert = require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {resolve}=require("node:path");
const {test}=require("node:test");
const {createContext,runInContext}=require("node:vm");
const jsp=readFileSync(resolve(__dirname,"../../main/webapp/WEB-INF/views/chat.jsp"),"utf8");
function slice(start,end) {
  const i=jsp.indexOf(start), j=jsp.indexOf(end,i);
  assert.ok(i>=0&&j>i, "missing script section: "+start);
  return jsp.slice(i,j);
}
// Runs the real openTask() from chat.jsp; msgHtml keeps the meta line so the
// displayed (minute-precision) time can be asserted alongside the order.
function taskPage(detail) {
  const nodes=new Map();
  function element() {return {hidden:false,textContent:"",innerHTML:"",href:"",
    style:{},dataset:{},scrollTop:0,scrollHeight:0,
    classList:{toggle(){},add(){},remove(){}}};}
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const context=createContext({
    CTX:"/dep",ME:"我",STAGE:{"执行中":60},
    currentId:null,currentTask:null,homeMode:true,lastMsgCount:0,historyRequest:0,historyTimer:undefined,clearTimeout(){},
    document:{getElementById:get,querySelectorAll:()=>[]},
    esc:value=>String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;"),
    badge:status=>"<span>"+status+"</span>",
    msgHtml:(kind,meta,inner)=>meta+"|"+inner+"\n",
    markdownMessage:text=>"<div>"+text+"</div>",
    icons(){},updateLeaderStatus(){},changeComposerScope(){},syncAttachmentControls(){},refreshTickets:async()=>{},
    requestAnimationFrame:fn=>fn(),
    api:async()=>detail
  });
  runInContext("let taskRequest = 0;\n"+
    slice("async function openTask(","// Keep one stable key"),context);
  return {context,get};
}
function detail(steps,comments) {
  return {task:{id:1,title:"工单甲",status:"执行中",assigneeName:"员工甲",deliverable:null},
    steps,comments,performance:null};
}
const MINUTE="2026-12-10 20:00";
// 北京时间 20:00:10 / 20:00:42 的 epoch 毫秒（展示同为 20:00）。
const T10=Date.parse("2026-12-10T12:00:10Z");
const T42=Date.parse("2026-12-10T12:00:42Z");

test("same minute: earlier comment renders before later step, display stays minute",async()=>{
  const p=taskPage(detail(
    [{stepTime:MINUTE,stepTimeMillis:T42,content:"后来步骤",source:null}],
    [{createTime:MINUTE,createTimeMillis:T10,authorName:"同事",content:"早先留言"}]));
  await p.context.openTask(1);
  const html=p.get("chatFlow").innerHTML;
  assert.ok(html.indexOf("早先留言")>=0 && html.indexOf("早先留言")<html.indexOf("后来步骤"),
    "20:00:10 留言应在 20:00:42 步骤之前: "+html);
  assert.match(html,/2026-12-10 20:00/);
  assert.doesNotMatch(html,/20:00:(10|42)/);
});

test("same minute: earlier step renders before later comment",async()=>{
  const p=taskPage(detail(
    [{stepTime:MINUTE,stepTimeMillis:T10,content:"早先步骤",source:null}],
    [{createTime:MINUTE,createTimeMillis:T42,authorName:"同事",content:"后来留言"}]));
  await p.context.openTask(1);
  const html=p.get("chatFlow").innerHTML;
  assert.ok(html.indexOf("早先步骤")>=0 && html.indexOf("早先步骤")<html.indexOf("后来留言"),
    "20:00:10 步骤应在 20:00:42 留言之前: "+html);
});

test("exact same instant keeps stable steps-first order",async()=>{
  const p=taskPage(detail(
    [{stepTime:MINUTE,stepTimeMillis:T10,content:"同刻步骤",source:null}],
    [{createTime:MINUTE,createTimeMillis:T10,authorName:"同事",content:"同刻留言"}]));
  await p.context.openTask(1);
  const html=p.get("chatFlow").innerHTML;
  assert.ok(html.indexOf("同刻步骤")<html.indexOf("同刻留言"),html);
});

test("legacy payload without millis still sorts by displayed minute",async()=>{
  const p=taskPage(detail(
    [{stepTime:"2026-12-10 20:05",content:"五分步骤",source:null}],
    [{createTime:"2026-12-10 20:01",authorName:"同事",content:"一分留言"}]));
  await p.context.openTask(1);
  const html=p.get("chatFlow").innerHTML;
  assert.ok(html.indexOf("一分留言")<html.indexOf("五分步骤"),html);
});
