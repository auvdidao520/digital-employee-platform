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
const flush=async()=>{for(let i=0;i<5;i++)await Promise.resolve();};
function detail(id,title,comments,status="执行中") {
  return {task:{id,title,status,assigneeName:"员工甲",deliverable:null},steps:[],
    comments:comments.map((content,i)=>({authorName:"同事",content,
      createTime:"2026-12-10 10:0"+i})),performance:null};
}
// Runs the real openTask() and 30s silent-sync interval from chat.jsp with
// manually ordered api() responses, so stale replies can land last.
function taskPage() {
  const nodes=new Map(), calls=[];
  let interval=null;
  function element() {return {hidden:false,textContent:"",innerHTML:"",href:"",
    style:{},dataset:{},scrollTop:0,scrollHeight:0,
    classList:{toggle(){},add(){},remove(){}}};}
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const context=createContext({
    CTX:"/dep",ME:"我",STAGE:{"执行中":60,"待审核":80},
    currentId:null,currentTask:null,homeMode:true,lastMsgCount:0,
    pendingLabel:"",historyRequest:0,historyTimer:undefined,
    clearTimeout(){},setInterval(fn){interval=fn;},
    requestAnimationFrame:fn=>fn(),
    document:{getElementById:get,querySelectorAll:()=>[]},
    esc:value=>String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;"),
    badge:status=>"<span>"+status+"</span>",
    msgHtml:(kind,meta,inner)=>inner,
    markdownMessage:text=>"<div>"+text+"</div>",
    icons(){},updateLeaderStatus(){},syncAttachmentControls(){},
    changeComposerScope(){},refreshTickets:async()=>{},
    api:path=>new Promise((resolvePromise,rejectPromise)=>
      calls.push({path,resolve:resolvePromise,reject:rejectPromise}))
  });
  const declaration=jsp.match(/let taskRequest = 0;/);
  assert.ok(declaration,"chat.jsp must declare the task-open request generation");
  const pollBusy=jsp.match(/let pollBusy = false;/);
  runInContext(declaration[0]+(pollBusy?pollBusy[0]:"")+
    slice("async function openTask(","// Keep one stable key")+
    slice("setInterval(async () => {","document.getElementById(\"sendBtn\")"),context);
  return {context,calls,get,interval:()=>interval()};
}

test("reopening the same task: a late first response cannot overwrite newer comments",async()=>{
  const p=taskPage();
  const first=p.context.openTask(1);
  const other=p.context.openTask(2);
  const reopened=p.context.openTask(1);
  assert.deepEqual(p.calls.map(c=>c.path),
    ["/api/tasks/1","/api/tasks/2","/api/tasks/1"]);
  // The reopened view returns first and already shows the new comment.
  p.calls[2].resolve(detail(1,"工单甲",["原有留言","期间新增留言"]));
  await reopened;
  assert.match(p.get("chatFlow").innerHTML,/期间新增留言/);
  p.calls[1].resolve(detail(2,"工单乙",["乙的留言"]));
  await other;
  assert.match(p.get("chatFlow").innerHTML,/期间新增留言/);
  // The very first request for the same task returns last, without the
  // new comment; it must not roll the page back.
  p.calls[0].resolve(detail(1,"工单甲",["原有留言"]));
  await first;
  assert.match(p.get("chatFlow").innerHTML,/期间新增留言/);
  assert.equal(p.get("headTitle").textContent,"工单甲");
  assert.equal(p.context.currentId,1);
  assert.equal(p.context.lastMsgCount,2);
});

test("a late failure from an earlier open cannot replace the reopened task",async()=>{
  const p=taskPage();
  const first=p.context.openTask(1);
  const reopened=p.context.openTask(1);
  p.calls[1].resolve(detail(1,"工单甲",["最新留言"]));
  await reopened;
  p.calls[0].reject(Error("旧请求失败"));
  await first;
  assert.match(p.get("chatFlow").innerHTML,/最新留言/);
  assert.doesNotMatch(p.get("chatFlow").innerHTML,/旧请求失败/);
});

test("normal sequential switching still renders each task",async()=>{
  const p=taskPage();
  const a=p.context.openTask(1);
  p.calls[0].resolve(detail(1,"工单甲",["甲的留言"]));
  await a;
  assert.equal(p.get("headTitle").textContent,"工单甲");
  assert.match(p.get("chatFlow").innerHTML,/甲的留言/);
  const b=p.context.openTask(2);
  p.calls[1].resolve(detail(2,"工单乙",["乙的留言"]));
  await b;
  assert.equal(p.get("headTitle").textContent,"工单乙");
  assert.match(p.get("chatFlow").innerHTML,/乙的留言/);
  assert.doesNotMatch(p.get("chatFlow").innerHTML,/甲的留言/);
});

test("timed refresh is not blocked: new comments re-render and status updates in place",async()=>{
  const p=taskPage();
  const opened=p.context.openTask(1);
  p.calls[0].resolve(detail(1,"工单甲",["原有留言"]));
  await opened;
  // Message count changed -> interval reopens the task and renders fresh data.
  const tick=p.interval();
  await flush();
  assert.equal(p.calls.length,2);
  p.calls[1].resolve(detail(1,"工单甲",["原有留言","刷新新增留言"]));
  await tick; await flush();
  assert.equal(p.calls.length,3);
  assert.equal(p.calls[2].path,"/api/tasks/1");
  p.calls[2].resolve(detail(1,"工单甲",["原有留言","刷新新增留言"]));
  await flush();
  assert.match(p.get("chatFlow").innerHTML,/刷新新增留言/);
  // Same count, status changed -> interval updates badge/status in place.
  const tick2=p.interval();
  await flush();
  p.calls[3].resolve(detail(1,"工单甲",["原有留言","刷新新增留言"],"待审核"));
  await tick2;
  assert.equal(p.context.currentTask.status,"待审核");
  assert.match(p.get("headBadge").innerHTML,/待审核/);
  assert.match(p.get("chatFlow").innerHTML,/刷新新增留言/);
});

test("a timed refresh started before switching away and back cannot roll the task back",async()=>{
  const p=taskPage();
  const opened=p.context.openTask(1);
  p.calls[0].resolve(detail(1,"工单甲",["原有留言"]));
  await opened;
  const tick=p.interval();
  await flush();
  assert.equal(p.calls.length,2);
  const other=p.context.openTask(2);
  p.calls[2].resolve(detail(2,"工单乙",["乙的留言"]));
  await other;
  const reopened=p.context.openTask(1);
  p.calls[3].resolve(detail(1,"工单甲",["原有留言","期间新增留言"],"待审核"));
  await reopened;
  // The pre-switch refresh now returns with the older snapshot.
  p.calls[1].resolve(detail(1,"工单甲",["原有留言"]));
  await tick; await flush();
  assert.match(p.get("chatFlow").innerHTML,/期间新增留言/);
  assert.equal(p.context.currentTask.status,"待审核");
  assert.equal(p.calls.length,4);
});

test("slow detail replies slower than the poll interval are still applied (single-flight)",async()=>{
  const p=taskPage();
  const opened=p.context.openTask(1);
  p.calls[0].resolve(detail(1,"工单甲",["原有留言"]));
  await opened;
  assert.equal(p.context.currentTask.status,"执行中");
  // Poll tick 1 starts a detail request that takes longer than 30s.
  const tick1=p.interval();
  await flush();
  assert.equal(p.calls.length,2);
  // Ticks 2 and 3 fire while it is still in flight: they must not start
  // overlapping requests that would mark the slow reply as stale.
  p.interval();
  p.interval();
  await flush();
  assert.equal(p.calls.length,2);
  // The slow success reply lands and updates the status in place.
  p.calls[1].resolve(detail(1,"工单甲",["原有留言"],"待审核"));
  await tick1;
  assert.equal(p.context.currentTask.status,"待审核");
  assert.match(p.get("headBadge").innerHTML,/待审核/);
  // Polling resumes after completion, and a failure also releases the flight.
  const tick2=p.interval();
  await flush();
  assert.equal(p.calls.length,3);
  p.calls[2].reject(Error("网络慢且失败"));
  await tick2;
  const tick3=p.interval();
  await flush();
  assert.equal(p.calls.length,4);
  p.calls[3].resolve(detail(1,"工单甲",["原有留言"],"待审核"));
  await tick3;
  assert.equal(p.context.currentTask.status,"待审核");
});
