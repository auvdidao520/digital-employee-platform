const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const jsp = readFileSync(resolve(__dirname,"../../main/webapp/WEB-INF/views/schedules.jsp"),"utf8");
const start = jsp.indexOf("const CTX");
const src = jsp.slice(start,jsp.indexOf("</script>",start)).replaceAll("${ctx}","/dep").replaceAll("\\${","${");
const ok = data => ({ok:true,status:200,json:async()=>({code:0,data})});
const denied = message => ({ok:true,status:200,json:async()=>({code:1,msg:message})});
const idle = () => new Promise(resolve=>setImmediate(resolve));
const wait = () => { let resolve; return {promise:new Promise(done=>{resolve=done;}),resolve}; };
function setup(overrides) {
  const messages=[],req=[],styles={},nodes={};
  const get=id=>nodes[id]??=({hidden:true,style:{},textContent:"",value:"",innerHTML:"",scrollIntoView(){}});
  const form=get("schedForm");
  form.reset=()=>{get("fId").value="";get("fName").value="";};
  const options=[{value:""}];
  const assignee=get("fAssignee");
  let selected="";
  Object.defineProperty(assignee,"value",{get:()=>selected,set:value=>{
    selected=options.some(o=>String(o.value)===String(value))?String(value):"";
  }});
  assignee.options=options;
  assignee.appendChild=item=>{options.push(item);item.remove=()=>{options.splice(options.indexOf(item),1);};};
  const rows=[{id:1,name:"Paused",enabled:0,preset:"DAILY",taskTitle:"Inspect",assigneeId:9,assigneeName:"Assigned employee"},
    {id:2,name:"Newer",enabled:1,preset:"DAILY",taskTitle:"Second"}];
  const defaults={
    "GET /api/schedules":()=>ok(rows), "GET /api/employees":()=>ok([]),
    "PUT /api/schedules/1":()=>ok(rows[0]),"POST /api/schedules":()=>ok(rows[0])
  };
  const handlers={...defaults,...overrides};
  const sandbox={
    ...Object.fromEntries("schedForm schedList fId fName fPreset fCron fTitle fContent fSkill fAssignee cronField formTitle resetBtn runsTitle runsList runsPanel".split(" ").map(id=>[id,get(id)])),
    document:{getElementById:get,createElement:()=>({}),querySelectorAll:()=>[]},
    window:{scrollTo(){}},reveal(){},icons(){},confirm:()=>true,toast:m=>messages.push(m),alert:m=>messages.push(m),
    fetch:async (url,init={})=>{
      const key=(init.method||"GET")+" "+url.replace(/^\/dep/,"");
      req.push([key,init.body&&JSON.parse(init.body)]);
      assert.ok(handlers[key],"unexpected routing "+key);
      return handlers[key]();
    }
  };
  runInNewContext(src,sandbox);
  return {messages,req,get,form,sandbox};
}

test("editing a paused schedule does not implicitly ask the server to enable it",async()=>{
  const p=setup(); await idle(); p.sandbox.editSched(1);
  await p.form.onsubmit({preventDefault(){}}); await idle();
  const body=p.req.find(([route])=>route==="PUT /api/schedules/1")[1];
  assert.notEqual(body.enabled,1);
});

test("a late employee list cannot silently replace the original assignee with Router",async()=>{
  const list=wait();
  const p=setup({"GET /api/employees":()=>list.promise});
  await idle(); p.sandbox.editSched(1);
  list.resolve(ok([{id:9,name:"Assigned employee",roleType:"测试"}])); await idle();
  await p.form.onsubmit({preventDefault(){}}); await idle();
  const body=p.req.find(([route])=>route==="PUT /api/schedules/1")[1];
  assert.equal(body.assigneeId,9);
});

test("a refused delete never says the schedule was deleted",async()=>{
  const p=setup({"DELETE /api/schedules/1":()=>denied("SQLite busy")});
  await idle(); await p.sandbox.delSched(1); await idle();
  assert.doesNotMatch(p.messages.join(" "),/已删除/);
  assert.match(p.messages.join(" "),/删除失败/);
});

test("slower history from the previous schedule cannot overwrite the latest selection",async()=>{
  const first=wait();
  const p=setup({"GET /api/schedules/1/runs":()=>first.promise,"GET /api/schedules/2/runs":()=>ok([])});
  await idle(); p.sandbox.showRuns(1); p.sandbox.showRuns(2); await idle();
  first.resolve(ok([])); await idle();
  assert.match(p.get("runsTitle").textContent,/Newer/);
});

test("double-submit while saving creates only one schedule",async()=>{
  const first=wait();
  const p=setup({"POST /api/schedules":()=>first.promise});
  await idle();
  p.form.onsubmit({preventDefault(){}}); p.form.onsubmit({preventDefault(){}});
  assert.equal(p.req.filter(([route])=>route==="POST /api/schedules").length,1);
  assert.equal(p.get("saveSchedule").disabled,true);
  first.resolve(ok({id:3})); await idle();
  assert.equal(p.get("saveSchedule").disabled,false);
});

test("a failed toggle resets the visible switch to its last confirmed state",async()=>{
  const p=setup({"POST /api/schedules/1/toggle":()=>Promise.reject(Error("offline"))});
  await idle();
  const control={checked:true,disabled:false};
  await p.sandbox.toggleSched(1,true,control); await idle();
  assert.equal(control.checked,false);
  assert.equal(control.disabled,false);
  assert.match(p.messages.join(" "),/切换失败/);
});

test("a late save receipt does not clear edits typed while waiting",async()=>{
  const first=wait();
  const p=setup({"POST /api/schedules":()=>first.promise});
  await idle();
  p.get("fName").value="版本一";
  p.get("fContent").value="版本一";
  p.form.onsubmit({preventDefault(){}});
  p.get("fContent").value="后来补写的内容";
  first.resolve(ok({id:3})); await idle();
  assert.equal(p.get("fContent").value,"后来补写的内容");
  assert.equal(p.get("fName").value,"版本一");
  assert.match(p.messages.join(" "),/未保存的新改动/);
});

test("an unchanged form still clears after a successful save",async()=>{
  const first=wait();
  const p=setup({"POST /api/schedules":()=>first.promise});
  await idle();
  p.get("fName").value="版本一";
  p.form.onsubmit({preventDefault(){}});
  first.resolve(ok({id:3})); await idle();
  assert.equal(p.get("fName").value,"");
  assert.match(p.messages.join(" "),/定时任务已创建/);
  assert.doesNotMatch(p.messages.join(" "),/未保存/);
});
