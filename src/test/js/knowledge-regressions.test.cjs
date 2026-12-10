const assert = require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {resolve}=require("node:path");
const {test}=require("node:test");
const {createContext,runInContext}=require("node:vm");
const jsp=readFileSync(resolve(__dirname,"../../main/webapp/WEB-INF/views/knowledge.jsp"),"utf8");
const first=jsp.indexOf("const CTX");
const script=jsp.slice(first,jsp.indexOf("</script>",first)).replaceAll("${ctx}","/dep").replaceAll("\\${","${");
const ok=data=>({ok:true,status:200,json:async()=>({code:0,data})});
const entry=(id,title)=>({id,title,category:"编码规范",content:"内容"});
const idle=()=>new Promise(r=>setImmediate(r));
const pending=()=>{let then;return{promise:new Promise(r=>{then=r}),send:then};};
function page(overrides) {
  const dom=new Map(), seen=[], messages=[], timers=new Map();
  const get=id=>{
    if(!dom.has(id))dom.set(id,{value:"",style:{},hidden:true,innerHTML:"",textContent:"",querySelectorAll:()=>[],scrollIntoView(){}});
    return dom.get(id);
  };
  let seq=0;
  get("kbForm").reset=()=>{};
  const routes={
    "GET /api/knowledge/categories":()=>ok(["编码规范"]),
    "GET /api/knowledge?":()=>ok([]),
    "POST /api/knowledge":()=>ok(entry(9,"保存")),
    ...overrides
  };
  const context=createContext({
    ...Object.fromEntries("kbToolbar kbChips kbGrid kbDetail kbKeyword kbForm kTitle kCategory kContent".split(" ").map(id=>[id,get(id)])),
    document:{getElementById:get}, URLSearchParams,
    fetch:async(url,opts={})=>{
      const key=(opts.method||"GET")+" "+url.replace(/^\/dep/,"");
      seen.push(key); assert.ok(routes[key],key); return routes[key]();
    },
    toast:m=>messages.push(m),alert:m=>messages.push(m),icons(){},reveal(){},
    setTimeout:(fn,ms)=>{ const id=++seq;timers.set(id,fn); return id; },
    clearTimeout:id=>timers.delete(id)
  });
  runInContext(script,context);
  return {get,context,seen,messages,timers};
}

test("an older search does not replace results for the current keyword",async()=>{
  const a=pending();
  const p=page({"GET /api/knowledge?keyword=old":()=>a.promise,
    "GET /api/knowledge?keyword=new":()=>ok([entry(2,"Fresh entry")])});
  await idle();
  runInContext('curKeyword="old"; load(); curKeyword="new"; load();',p.context);
  await idle();
  a.send(ok([entry(1,"Old entry")])); await idle();
  assert.match(p.get("kbGrid").innerHTML,/Fresh entry/);
  assert.doesNotMatch(p.get("kbGrid").innerHTML,/Old entry/);
});

test("late details do not replace the current clicked entry",async()=>{
  const a=pending();
  const p=page({"GET /api/knowledge/1":()=>a.promise,"GET /api/knowledge/2":()=>ok(entry(2,"Current detail"))});
  await idle(); p.context.showDetail(1); p.context.showDetail(2);
  await idle(); a.send(ok(entry(1,"Old detail"))); await idle();
  assert.match(p.get("kbDetail").innerHTML,/Current detail/);
});

test("a failed knowledge search is not displayed as an empty result",async()=>{
  const p=page({"GET /api/knowledge?":()=>({ok:false,status:503,json:async()=>({code:503,msg:"unavailable"})})});
  await idle();
  assert.doesNotMatch(p.get("kbGrid").innerHTML,/暂无条目/);
  assert.match(p.get("kbGrid").innerHTML,/查询失败/);
});

test("a double submit does not create duplicate knowledge entries",async()=>{
  const a=pending();
  const p=page({"POST /api/knowledge":()=>a.promise});
  await idle();
  p.get("kbForm").onsubmit({preventDefault(){}}); p.get("kbForm").onsubmit({preventDefault(){}});
  assert.equal(p.seen.filter(k=>k==="POST /api/knowledge").length,1);
  assert.equal(p.get("saveKnowledge").disabled,true);
  a.send(ok(entry(9,"saved"))); await idle();
  assert.equal(p.get("saveKnowledge").disabled,false);
});
