<%@ taglib prefix="dep" tagdir="/WEB-INF/tags" %>
<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>任务详情 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/task/list" variant="workspace" />
  
</aside>
<main class="main" id="app"><div class="panel"><div class="skel skel-line w40"></div><div class="skel skel-line w80"></div><div class="skel skel-line w60"></div></div><div class="panel"><div class="skel skel-line"></div><div class="skel skel-line w80"></div><div class="skel skel-line w60"></div><div class="skel skel-line w40"></div></div></main>
<script>
const CTX = "${ctx}";
const TASK_ID = ${taskId};
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done", "待核对":"t-review", "待答复":"t-wait", "执行受阻":"t-pending", "执行失败":"t-pending", "已停止":"t-pending", "已关闭":"t-pending" };
let employees = [];
let detailLoaded = false; // 详情已成功渲染后，刷新失败保留当前页面与输入，不整页替换
function fmt(dt) { return dt ? String(dt).replace("T", " ").slice(0, 16) : "—"; }
// 产出正文为空不等于没提交：已提交/已验收的空产出（线下交付）须与未提交区分（Issue #427）
function deliverableText(t) {
  const text = t.deliverable == null ? "" : String(t.deliverable);
  if (text.trim() !== "") return text;
  if (t.status === "已完成") return "本次验收未记录产出物";
  if (t.status === "待审核") return "本次提交未记录产出物";
  return "尚未提交";
}
// 已停用员工不能接单（后台 prepareContext 守卫保留，防页面打开后状态变化）：
// 转交名单须标注并禁用，不能当普通人选让用户提交才被拒；无可选员工时说明原因（Issue #451）
function transferHtml() {
  const selectable = employees.filter(e => e.status !== "停用");
  if (!selectable.length) {
    return '<span style="font-size:13px;color:var(--muted)">暂无可转交的员工：'
      + (employees.length ? "在册员工均已停用" : "暂无在册员工") + "</span>";
  }
  const options = employees.map(e => e.status === "停用"
    ? '<option value="' + esc(e.id) + '" disabled>' + esc(e.name) + "（已停用，不能接单）</option>"
    : '<option value="' + esc(e.id) + '">' + esc(e.name) + "</option>").join("");
  return '<select id="inAssignee">' + options + "</select> "
    + '<button class="ghost" onclick="act(\'转交\',{assigneeId:+document.getElementById(\'inAssignee\').value})">'
    + '<i data-lucide="arrow-right"></i>转交</button>';
}
function post(url, body) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}) }).then(r => r.json());
}
let commentSending = false;
let commentRequest = null; // { content, requestId }：同一次提交的重试复用，成功或改稿后作废
function newCommentRequestId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
  });
}
async function sendComment(btn) {
  if (commentSending) return;
  const box = document.getElementById("inComment");
  const content = box.value;
  if (!commentRequest || commentRequest.content !== content) {
    commentRequest = { content, requestId: newCommentRequestId() };
  }
  commentSending = true;
  if (btn) btn.disabled = true;
  try {
    const r = await post(CTX + "/api/tasks/" + TASK_ID + "/comments",
      { content, requestId: commentRequest.requestId });
    if (r.code !== 0) { alert(r.msg || "留言发送失败"); return; }
    commentRequest = null;
    if (box.value === content) box.value = ""; // 等待期间新写的草稿不属于本次提交，不清（#407 同类）
    load();
  } catch (e) {
    alert("留言发送失败：" + (e && e.message ? e.message : "网络异常，请重试"));
  } finally {
    commentSending = false;
    if (btn) btn.disabled = false;
  }
}
let stepSending = false;
async function appendStep(btn) {
  if (stepSending) return;
  const box = document.getElementById("inStep");
  const content = box.value;
  stepSending = true;
  if (btn) btn.disabled = true;
  try {
    const r = await post(CTX + "/api/tasks/" + TASK_ID + "/steps", { content });
    if (r.code !== 0) { alert(r.msg || "追加步骤失败"); return; }
    if (box.value === content) box.value = "";
    load();
  } catch (e) {
    alert("追加步骤失败：" + (e && e.message ? e.message : "网络异常，请重试"));
  } finally {
    stepSending = false;
    if (btn) btn.disabled = false;
  }
}
function act(action, extra) {
  post(CTX + "/api/tasks/" + TASK_ID + "/status", Object.assign({ action }, extra || {}))
    .then(res => {
      if (!res || typeof res.code !== "number") throw new Error("回执格式异常");
      if (res.code !== 0) { alert(res.msg || action + "失败"); return; }
      toast("已" + action); load();
    })
    .catch(() => {
      // 连接在回执前中断或回执无法解析：服务器可能已处理，不能断言失败或成功（#426）。
      // 不自动刷新，保留当前输入；由用户决定是否读取最新状态核对，避免重复提交。
      const label = action === "审核通过" ? "审核" : action;
      if (confirm(label + "结果未确认：连接在收到回执前中断，服务器可能已处理，也可能尚未处理。"
          + "请勿直接重复提交。是否现在读取最新状态核对？")) load();
    });
}
function approveWithBusinessScore() {
  const raw = document.getElementById("inBiz").value.trim();
  // 留空表示不指定业务结果分，后台按默认值结算；显式输入 0 才是最低分（Issue #267）
  act("审核通过", raw === "" ? {} : { businessScore: +raw });
}
async function showEvidence() {
  const box = document.getElementById("nativeEvidence");
  if (!box) return;
  try {
    const response=await fetch(CTX+"/api/chat/leader/work-orders/"+TASK_ID+"/evidence").then(r=>r.json());
    if (response.code!==0) throw new Error(response.msg);
    const e=response.data;
    box.replaceChildren();
    const title=document.createElement("h3"); title.textContent="原生执行证据（未分类）"; box.append(title);
    for (const order of e.orders||[]) {
      const line=document.createElement("p");
      line.textContent="工单 "+order.id+" · "+order.status+" · 草稿（非交付）";
      const pre=document.createElement("pre"); pre.textContent=order.draft||order.question||"—";
      box.append(line,pre);
    }
    for (const receipt of e.delivered||[]) {
      const line=document.createElement("label");
      const check=document.createElement("input"); check.type="checkbox"; check.className="receipt-choice";
      check.value=receipt.idempotencyKey||""; check.disabled=!check.value||!receipt.body||receipt.action!=="message.reply";
      line.append(check,document.createTextNode(" 选择实际最终成果（需人工核实）"));
      const pre=document.createElement("pre"); pre.textContent=receipt.body||"—";
      box.append(line,pre);
    }
    if(e.confirmation){const audit=document.createElement("p");audit.textContent="已人工核对，选定回传："+(e.confirmation.receiptKeys||[]).join("、");box.append(audit);}
    if (e.stage==="delivery-unconfirmed" && e.snapshot && (e.delivered||[]).length) {
      const button=document.createElement("button"); button.textContent="确认选定交付，提交业务审核";
      button.onclick=async ()=>{
        const keys=Array.from(box.querySelectorAll(".receipt-choice:checked"),n=>n.value);
        if (!keys.length || !confirm("请先在原生侧核对全部工单已结束、选定回传确为最终成果。确认后进入业务审核，不自动结算绩效。")) return;
        button.disabled=true;
        try {
          const result=await post(CTX+"/api/chat/leader/work-orders/"+TASK_ID+"/confirm-delivery",
            {snapshot:e.snapshot,keys,attested:true});
          if (result.code!==0) throw new Error(result.msg);
          load();
        } catch(err) { alert(err.message); showEvidence(); }
      };
      box.append(button);
    }
  } catch(e) { box.textContent="证据读取失败："+e.message; }
}
function load() {
  Promise.all([
    fetch(CTX + "/api/tasks/" + TASK_ID).then(r => r.json()),
    fetch(CTX + "/api/employees").then(r => r.json()).catch(() => ({ code: -1, data: null }))
  ]).then(([res, empRes]) => {
    if (res.code !== 0) {
      if (detailLoaded) { alert("最新状态读取失败：" + (res.msg || "服务器未返回详情")
        + "。当前页面与输入已保留，请稍后重试核对。"); return; }
      app.innerHTML = "<p>" + esc(res.msg) + "</p>"; return;
    }
    const employeesUnavailable = !(empRes.code === 0 && Array.isArray(empRes.data));
    employees = employeesUnavailable ? [] : empRes.data;
    const d = res.data, t = d.task;
    const STAGES = ["待派发", "待接单", "执行中", "待审核", "已完成"];
    const stageIdx = STAGES.indexOf(t.status);
    const DIMS = [["质量", "qualityScore"], ["效率", "efficiencyScore"], ["业务结果", "businessScore"], ["合规", "complianceScore"], ["成本", "costScore"]];
    const manualActions = {
      "待派发": `<button onclick="post(CTX+'/api/tasks/'+TASK_ID+'/dispatch').then(r=>{if(r.code!==0){alert(r.msg);return;}toast(r.data.reason);load()})"><i data-lucide="sparkles"></i>Router 自动派单</button>`,
      "待接单": `<button onclick="act('接单')"><i data-lucide="check"></i>接单</button>`,
      "执行中": `<input id="inDeliverable" placeholder="产出物（提交时填写）" size="26">
                 <button onclick="act('提交',{deliverable:document.getElementById('inDeliverable').value})"><i data-lucide="send"></i>提交审核</button>
                 \${employeesUnavailable
                   ? `<span style="font-size:13px;color:var(--muted)">员工列表暂不可用，转交暂不可用</span>`
                   : transferHtml()}`,
      "待审核": `<input id="inBiz" type="number" min="0" max="100" value="85" style="width:110px" title="业务结果分">
                 <button onclick="approveWithBusinessScore()"><i data-lucide="badge-check"></i>审核通过并结算绩效</button>
                 <button class="ghost" onclick="act('打回')"><i data-lucide="rotate-ccw"></i>打回重做</button>`,
      "已完成": `<select id="inKbCat"><option>复盘经验</option><option>编码规范</option><option>常见 Bug 模式</option><option>接口约定</option></select>
                 <button onclick="post(CTX+'/api/knowledge/from-task/'+TASK_ID,{category:document.getElementById('inKbCat').value}).then(r=>{if(r.code!==0){alert(r.msg);return;}toast('已沉淀到知识库')})"><i data-lucide="library"></i>沉淀到知识库</button>`
    }[t.status] || "";
    const actionHtml = t.nativeStage && t.status !== "已完成"
      ? (t.status === "待审核" && t.nativeStage === "delivery-confirmed" ? `<button onclick="act('审核通过')"><i data-lucide="badge-check"></i>审核通过</button>` : "")
      : manualActions;
    const progressHtml = !t.nativeStage && stageIdx >= 0
      ? `<div class="progress-wrap"><div class="pbar"><div class="pbar-fill" data-bar="\${esc(stageIdx * 25)}"></div></div><div class="progress-steps">\${STAGES.map((st, i) => `<span class="\${esc(i <= stageIdx ? "on" : "")}">\${st}</span>`).join("")}</div></div>`
      : "";
    const p = d.performance;
    // 全页重建前快照未提交草稿（含等待刷新期间新写的），重建后回填，避免留言/步骤
    // 保存成功连带清空产出物、执行步骤等其他输入框（#422）；已提交并清空的字段快照为空，不受影响。
    const drafts = {};
    for (const id of ["inComment", "inStep", "inDeliverable", "inAssignee", "inBiz", "inKbCat"]) {
      const el = document.getElementById(id);
      if (el) drafts[id] = el.value;
    }
    app.innerHTML = `
      <div class="topbar"><div><h2>\${esc(t.title)}</h2>
      <div class="sub"><a class="tbtn" href="${ctx}/task/list"><i data-lucide="arrow-left"></i>返回任务列表</a> · 创建于 \${fmt(t.createTime)} · 截止 \${fmt(t.deadline)}</div></div>
      <span class="tag \${esc(STATUS_CLASS[t.status])}" style="font-size:14px;padding:5px 14px">\${esc(t.status)}</span></div>
      <div class="panel"><h3>任务说明</h3><p style="font-size:14.5px;line-height:1.7">\${esc(t.content ?? "")}</p>
      <p style="margin-top:10px;font-size:13.5px;color:var(--muted)">发布人：\${esc(t.creatorName ?? "—")} · 优先级：\${esc(t.priority)} · 所需技能：\${esc(t.requiredSkill ?? "—")} ·
      负责员工：\${esc(t.assigneeName ? t.assigneeName + "（" + t.assigneeRole + "数字员工）" : t.nativeStage ? "Vika Worker" : "尚未派单")}</p>
      \${t.assigneeId ? `<p style="margin-top:6px;font-size:13.5px">该任务由智能体 <b>\${esc(t.assigneeName)}</b> 执行 · <a class="tbtn" href="${ctx}/agent/console/\${esc(t.assigneeId)}"><i data-lucide="settings-2"></i>进入智能体控制台</a></p>` : ""}
      \${progressHtml}
      <div class="actions">\${actionHtml}</div></div>
      <div class="grid2">
        <div class="panel"><h3>执行步骤（平台观测与留痕）</h3><div class="timeline">
          \${d.steps.map(s => `<div><span class="tt">\${fmt(s.stepTime)}</span>\${esc(s.content)}\${s.source === "Vika 同步" ? ' <span class="tag" style="font-size:11px">来源：Vika 同步</span>' : ""}</div>`).join("") || "暂无记录"}</div>
          \${t.vikaSessionId ? `<div class="actions"><span style="font-size:12.5px;color:var(--muted)">Vika 会话：\${esc(t.vikaSessionId)}</span>
            <button class="ghost" onclick="post(CTX+'/api/tasks/'+TASK_ID+'/sync-vika').then(r=>{alert((r.data && r.data.message) || r.msg);load()})"><i data-lucide="refresh-cw"></i>同步 Vika 记录</button></div>` : ""}
          \${t.nativeStage ? '': `<div class="actions"><input id="inStep" placeholder="追加一条执行步骤" size="30">
            <button class="ghost" onclick="appendStep(this)"><i data-lucide="plus"></i>追加步骤</button></div>`}
          <h3 style="margin-top:16px">协作留言</h3>
          \${d.comments.map(c => `<div class="cmt"><b>\${esc(c.authorName)}</b><span>\${fmt(c.createTime)}</span><br>\${esc(c.content)}</div>`).join("") || '<p style="color:var(--muted);font-size:13.5px">暂无留言</p>'}
          <textarea class="ta" id="inComment" placeholder="写一条协作留言" style="margin-top:10px"></textarea>
          <div class="actions"><button class="ghost" onclick="sendComment(this)"><i data-lucide="send"></i>发送留言</button></div>
        </div>
        <div>
          \${d.agentContext ? `<div class="panel"><h3>智能体执行上下文（配置快照）</h3>
            <p style="font-size:13.5px;line-height:1.7">派单方式：\${esc(d.agentContext.dispatchMode)} · 工具：\${esc(d.agentContext.tools)}<br>
            长期记忆：\${esc(d.agentContext.memoryEnabled ? "开启" : "关闭")} · temperature：\${esc(d.agentContext.temperature)} · maxTokens：\${esc(d.agentContext.maxTokens)}<br>
            历史上下文：\${esc(d.agentContext.historyContext)}</p></div>` : ""}
          <div class="panel"><h3>子任务</h3><ul class="check">
            \${d.subtasks.map(s => `<li class="\${esc(s.done ? "done" : "")}">\${s.done ? '<span class="cbx on"><i data-lucide="check"></i></span>' : '<span class="cbx"></span>'}\${esc(s.name)}</li>`).join("") || '<li style="color:var(--muted)">暂无子任务</li>'}</ul></div>
          \${t.nativeStage ? '<div class="panel" id="nativeEvidence">正在读取原生观测证据…</div>' : ""}
          <div class="panel"><h3>产出物</h3><p style="font-size:14.5px">\${esc(deliverableText(t))}</p></div>
          \${p ? `<div class="panel"><h3>本单绩效（验收自动结算）</h3>
            \${DIMS.map(([n, k]) => `<div class="scorerow"><span>\${n}</span><div class="pbar"><div class="pbar-fill" data-bar="\${esc(p[k])}"></div></div><b data-count="\${esc(p[k])}">0</b></div>`).join("")}
            <div class="scorerow"><span><b>综合</b></span><div class="pbar"><div class="pbar-fill total" data-bar="\${esc(p.totalScore)}"></div></div><b data-count="\${esc(p.totalScore)}" style="color:var(--accent)">0</b></div></div>` : ""}
        </div>
      </div>`;
    for (const [id, value] of Object.entries(drafts)) {
      const el = document.getElementById(id);
      if (el && el.value !== value) el.value = value;
      // 刷新间隙被停用的员工即使留有草稿选择也不能恢复为选中（#451），回落首个可选人选
      if (id === "inAssignee" && el && el.selectedOptions && el.selectedOptions[0]
          && el.selectedOptions[0].disabled) {
        const first = Array.from(el.options).find(o => !o.disabled);
        if (first) el.value = first.value;
      }
    }
    detailLoaded = true;
    animateBars(app);
    if (t.nativeStage) showEvidence();
  }).catch(e => {
    if (detailLoaded) { alert("最新状态读取失败：" + (e && e.message ? e.message : "网络异常")
      + "。当前页面与输入已保留，请稍后重试核对。"); return; }
    app.innerHTML = "<p>任务详情加载失败：" + esc(e && e.message ? e.message : "网络异常") + "</p>";
  });
}
load();
</script>
</body>
</html>
