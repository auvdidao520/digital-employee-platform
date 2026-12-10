const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInContext, runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname, "../../main/webapp/WEB-INF/views/tasks.jsp"), "utf8");
const start = jsp.indexOf("const CTX");
const script = jsp.slice(start,jsp.indexOf("</script>",start)).replaceAll("${ctx}","/dep").replaceAll("\\${","${");
const ok = data => ({ok:true,status:200,json:async()=>({code:0,data})});
const settle = () => new Promise(resolve=>setImmediate(resolve));

function page(overrides) {
  const messages = [], requests = [], timers = new Map(), entries = new Map();
  const get = id => {
    if(!entries.has(id)) entries.set(id, {
      id, hidden:true, value:"", writes:0, _html:"",
      set innerHTML(value){ this._html=value; ++this.writes; },
      get innerHTML(){ return this._html; },
      insertAdjacentHTML(_where,html){ this.innerHTML+=html; }
    });
    return entries.get(id);
  };
  const seed={title:"Existing task",id:7,status:"待派发",priority:"中"};
  let sequence=0, aborts=0;
  const form=get("pubForm");
  form.querySelector = ()=>get("pSubmit");
  const fields={pTitle:{value:"A new task"},pContent:{value:"hello"},pPriority:{value:"中"},pSkill:{value:""},pDeadline:{value:""}};
  form.reset = ()=>{ ++aborts; fields.pTitle.value=""; fields.pContent.value=""; fields.pPriority.value="中"; fields.pSkill.value=""; fields.pDeadline.value=""; };
  const defaults = {
    "/api/tasks": init=>init.method==="POST" ? ok({id:8}) : ok([seed]),
    "/api/agents": ()=>ok([{employee:{id:1,name:"A"}},{employee:{id:2,name:"B"}}]),
    "/api/chat/leader": ()=>ok([]),
    "/api/tasks/8/dispatch": ()=>ok({reason:"delivered"}),
    "/api/tasks/7/assign": ()=>ok({assigneeName:"B"})
  };
  const routes={...defaults,...overrides};
  const sandbox={
    filters:get("filters"), taskBody:get("taskBody"), pubForm:form,
    ...fields,
    document:{getElementById:get,activeElement:null,querySelectorAll:()=>[]},
    esc:x=>String(x??""), location:{hash:""}, icons(){},reveal(){},
    fetch:async (path,init={})=>{
      const url=path.replace(/^\/dep/,"");
      requests.push([url,init.method||"GET",init.body]);
      assert.ok(routes[url],"unexpected routing "+url);
      return routes[url](init);
    },
    toast:message=>messages.push(message),alert:message=>messages.push(message),
    setTimeout:(handler,ms)=>{ const timer=++sequence; timers.set(timer,{handler,ms}); return timer; },
    clearTimeout:timer=>timers.delete(timer)
  };
  runInNewContext(script,sandbox);
  return {messages,requests,timers,get,form,sandbox,resets:()=>aborts};
}

test("an idle native list keeps checking for work orders created elsewhere",async()=>{
  let list=[];
  const p=page({"/api/chat/leader":()=>ok(list)});
  await settle();
  assert.equal(p.timers.size,1);
  const next=p.timers.values().next().value;
  assert.ok(next.ms>=8000);
  list=[{nativeWorkOrders:[{id:"t2",title:"New work order",status:"执行中",active:true}]}];
  await next.handler(); await settle();
  assert.match(p.get("nativeTaskBody").innerHTML,/New work order/);
});

test("polling a changed native order does not replace the legacy assignee form",async()=>{
  let state="执行中";
  const p=page({"/api/chat/leader":()=>ok([{nativeWorkOrders:[{id:"t2",title:"Native",status:state,active:true}]}])});
  await settle();
  const legacy=p.get("taskBody");
  assert.match(legacy.innerHTML,/assignSel-7/);
  const count=legacy.writes;
  state="已完成";
  await p.timers.values().next().value.handler(); await settle();
  assert.equal(legacy.writes,count);
  assert.match(p.get("nativeTaskBody").innerHTML,/已完成/);
});

test("legacy tasks remain visible when only the agent list is unavailable",async()=>{
  const p=page({"/api/agents":()=>Promise.reject(Error("offline"))});
  await settle();
  assert.match(p.get("taskBody").innerHTML,/Existing task/);
  assert.equal(p.get("agentsNotice").hidden,false);
  assert.equal(p.get("legacyWorkNotice").hidden,true);
});

test("a second submit while publishing does not create a duplicate task",async()=>{
  let confirm;
  const p=page({"/api/tasks":init=>init.method==="POST"?new Promise(resolve=>{confirm=resolve;}):ok([])});
  await settle();
  p.form.onsubmit({preventDefault(){}});
  p.form.onsubmit({preventDefault(){}});
  assert.equal(p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="POST").length,1);
  assert.equal(p.get("pSubmit").disabled,true);
  confirm(ok({id:8})); await settle();
  assert.equal(p.get("pSubmit").disabled,false);
});

test("a confirmed creation with failed auto dispatch is reported as a partial success",async()=>{
  const p=page({"/api/tasks/8/dispatch":()=>({ok:false,status:503,json:async()=>({code:503,msg:"Gateway offline"})})});
  await settle();
  p.form.onsubmit({preventDefault(){}}); await settle();
  assert.match(p.messages.join("\n"),/任务已发布.*自动派单失败/);
  assert.equal(p.resets(),1);
  assert.equal(p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="GET").length,2);
});

test("a late auto-dispatch receipt does not clear the next draft typed while waiting (Issue #407)",async()=>{
  let confirmDispatch;
  const p=page({"/api/tasks/8/dispatch":()=>new Promise(resolve=>{confirmDispatch=resolve;})});
  await settle();
  p.sandbox.pPriority.value="高";
  p.sandbox.pSkill.value="代码审查";
  p.sandbox.pDeadline.value="2026-12-11T10:00";
  const publishing=p.form.onsubmit({preventDefault(){}});
  await settle();
  assert.equal(p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="POST").length,1);
  assert.ok(p.requests.some(([url])=>url==="/api/tasks/8/dispatch"),"creation confirmed, dispatch still pending");
  p.sandbox.pTitle.value="下一张工单";
  p.sandbox.pContent.value="等待期间新填的正文";
  confirmDispatch(ok({reason:"delivered"}));
  await publishing; await settle();
  assert.equal(p.sandbox.pTitle.value,"下一张工单");
  assert.equal(p.sandbox.pContent.value,"等待期间新填的正文");
  assert.equal(p.sandbox.pPriority.value,"中");
  assert.equal(p.sandbox.pSkill.value,"");
  assert.equal(p.sandbox.pDeadline.value,"");
  assert.equal(p.resets(),0);
});

test("failed manual assignment gives feedback rather than an unhandled rejection",async()=>{
  const p=page({"/api/tasks/7/assign":()=>Promise.reject(Error("offline"))});
  await settle();
  p.get("assignSel-7").value="2";
  await p.sandbox.assignTask(7);
  assert.match(p.messages.join("\n"),/指派失败/);
});

test("status filters cover native 待答复 and legacy 待核对 rows (Issue #300)",async()=>{
  const p=page({
    "/api/chat/leader":()=>ok([{nativeWorkOrders:[{id:"t2",title:"Native awaiting reply",status:"待答复",active:true}]}]),
    "/api/tasks":()=>ok([{id:9,title:"Java pending check",status:"待核对",priority:"中"}])
  });
  await settle();
  const click=label=>{
    const match=p.get("filters").innerHTML.match(new RegExp(`onclick="([^"]*)">${label}</button>`));
    assert.ok(match,`missing status filter ${label}`);
    runInContext(match[1],p.sandbox);
  };
  for (const label of ["全部","待派发","待接单","执行中","待审核","已完成","待答复","待核对"]) click(label);
  click("全部");
  assert.match(p.get("nativeTaskBody").innerHTML,/Native awaiting reply/);
  assert.match(p.get("taskBody").innerHTML,/Java pending check/);
  click("待答复");
  assert.match(p.get("nativeTaskBody").innerHTML,/Native awaiting reply/);
  assert.doesNotMatch(p.get("taskBody").innerHTML,/Java pending check/);
  click("待核对");
  assert.doesNotMatch(p.get("nativeTaskBody").innerHTML,/Native awaiting reply/);
  assert.match(p.get("taskBody").innerHTML,/Java pending check/);
  assert.match(p.get("taskBody").innerHTML,/tag t-review">待核对</);
  click("待审核");
  assert.doesNotMatch(p.get("nativeTaskBody").innerHTML,/Native awaiting reply/);
  assert.doesNotMatch(p.get("taskBody").innerHTML,/Java pending check/);
});

test("publish sends deadline as Beijing wall time regardless of browser timezone (Issue #419)",async()=>{
  const p=page();
  await settle();
  p.sandbox.pDeadline.value="2026-12-11T09:30";
  await p.form.onsubmit({preventDefault(){}});
  const post=p.requests.find(([url,method])=>url==="/api/tasks"&&method==="POST");
  assert.ok(post,"missing create request");
  // 后端 Task.deadline 约定 yyyy-MM-dd HH:mm（GMT+8）：输入即北京时间，
  // 不得经 new Date().toISOString() 按浏览器时区换算成 ISO UTC 字符串（后端会 400 拒绝）
  assert.equal(JSON.parse(post[2]).deadline,"2026-12-11 09:30");
  assert.match(jsp,/截止时间（北京时间）/);
});

test("publish with empty deadline still sends null (Issue #419)",async()=>{
  const p=page();
  await settle();
  await p.form.onsubmit({preventDefault(){}});
  const post=p.requests.find(([url,method])=>url==="/api/tasks"&&method==="POST");
  assert.equal(JSON.parse(post[2]).deadline,null);
});

test("retry after a lost publish receipt reuses the submission id (Issue #429)",async()=>{
  let attempts=0;
  const p=page({"/api/tasks":init=>{
    if(init.method!=="POST") return ok([]);
    return ++attempts===1 ? Promise.reject(Error("offline")) : ok({id:8});
  }});
  await settle();
  await p.form.onsubmit({preventDefault(){}}); await settle();
  assert.match(p.messages.join("\n"),/发布未确认/);
  // 表单原样保留：直接重试必须带同一提交编号，服务端据此取回已创建工单
  await p.form.onsubmit({preventDefault(){}}); await settle();
  const posts=p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="POST")
    .map(([, ,body])=>JSON.parse(body));
  assert.equal(posts.length,2);
  assert.match(posts[0].requestId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(posts[1].requestId,posts[0].requestId);
  // 已确认后同内容再发布是新建另一张，必须换新编号
  p.sandbox.pTitle.value="A new task"; p.sandbox.pContent.value="hello";
  await p.form.onsubmit({preventDefault(){}}); await settle();
  const third=JSON.parse(p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="POST")[2][2]);
  assert.notEqual(third.requestId,posts[0].requestId);
});

test("editing the form after an unconfirmed publish starts a new submission id (Issue #429)",async()=>{
  const p=page({"/api/tasks":init=>init.method==="POST"
    ? Promise.reject(Error("offline")) : ok([])});
  await settle();
  await p.form.onsubmit({preventDefault(){}}); await settle();
  p.sandbox.pTitle.value="A changed task";
  await p.form.onsubmit({preventDefault(){}}); await settle();
  const posts=p.requests.filter(([url,method])=>url==="/api/tasks"&&method==="POST")
    .map(([, ,body])=>JSON.parse(body));
  assert.equal(posts.length,2);
  assert.notEqual(posts[1].requestId,posts[0].requestId);
});
