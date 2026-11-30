<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>任务详情 · 数字员工平台</title>
<link rel="stylesheet" href="${ctx}/assets/style.css">
<style>
.timeline{border-left:2px solid var(--line);margin:6px 0 0 6px;padding-left:18px}
.timeline div{position:relative;padding:0 0 14px}
.timeline div::before{content:"";position:absolute;left:-24px;top:4px;width:9px;height:9px;border-radius:50%;background:var(--gold)}
.timeline .tt{color:var(--muted);font-size:12px;margin-right:8px}
.check li{list-style:none;padding:5px 0;font-size:14px}
.check .done{color:var(--muted);text-decoration:line-through}
.cmt{padding:9px 0;border-bottom:1px solid #efe9da;font-size:14px}
.cmt b{color:var(--ink)} .cmt span{color:var(--muted);font-size:12px;margin-left:8px}
.actions{display:flex;gap:10px;margin-top:10px;flex-wrap:wrap;align-items:center}
.actions button{border:none;padding:9px 18px;border-radius:8px;cursor:pointer;font-size:14px;background:var(--ink);color:#f3ecd9}
.actions button.ghost{background:var(--card);color:var(--ink);border:1px solid var(--line)}
.actions input,.actions select{padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13.5px;background:#fff}
.scorebar{display:flex;gap:14px;flex-wrap:wrap}
.scorebar div{background:#faf6ec;border:1px solid var(--line);border-radius:10px;padding:10px 14px;font-size:13px}
.scorebar b{display:block;font-size:19px;color:var(--ink)}
textarea.ta{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font-size:14px;background:#fff;min-height:56px}
</style>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1><p>协作 · 绩效 · 闭环</p></div>
  <nav class="nav">
    <a href="${ctx}/dashboard">总览看板</a><a href="${ctx}/task/list" class="active">任务协作</a>
    <a href="${ctx}/employee/list">数字员工</a>
    <a href="${ctx}/performance">绩效看板</a><a href="${ctx}/rules">规则配置</a><a href="${ctx}/logout">退出登录</a>
  </nav>
  <div class="side-foot">员工原型：OVSA<br>Router 派单 · Worker 执行 · 绩效回流</div>
</aside>
<main class="main" id="app"></main>
<script>
const CTX = "${ctx}";
const TASK_ID = ${taskId};
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
let employees = [];
function fmt(dt) { return dt ? String(dt).replace("T", " ").slice(0, 16) : "—"; }
function post(url, body) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}) }).then(r => r.json());
}
function act(action, extra) {
  post(CTX + "/api/tasks/" + TASK_ID + "/status", Object.assign({ action }, extra || {}))
    .then(res => { if (res.code !== 0) alert(res.msg); load(); });
}
function load() {
  Promise.all([
    fetch(CTX + "/api/tasks/" + TASK_ID).then(r => r.json()),
    fetch(CTX + "/api/employees").then(r => r.json())
  ]).then(([res, empRes]) => {
    if (res.code !== 0) { app.innerHTML = "<p>" + res.msg + "</p>"; return; }
    employees = empRes.data;
    const d = res.data, t = d.task;
    const actionHtml = {
      "待派发": `<button onclick="post(CTX+'/api/tasks/'+TASK_ID+'/dispatch').then(r=>{if(r.code!==0)alert(r.msg);load()})">Router 自动派单</button>`,
      "待接单": `<button onclick="act('接单')">接单</button>`,
      "执行中": `<input id="inDeliverable" placeholder="产出物（提交时填写）" size="26">
                 <button onclick="act('提交',{deliverable:document.getElementById('inDeliverable').value})">提交审核</button>
                 <select id="inAssignee">\${employees.map(e => `<option value="\${e.id}">\${e.name}</option>`).join("")}</select>
                 <button class="ghost" onclick="act('转交',{assigneeId:+document.getElementById('inAssignee').value})">转交</button>`,
      "待审核": `<input id="inBiz" type="number" min="0" max="100" value="85" style="width:110px" title="业务结果分">
                 <button onclick="act('审核通过',{businessScore:+document.getElementById('inBiz').value})">审核通过并结算绩效</button>
                 <button class="ghost" onclick="act('打回')">打回重做</button>`,
      "已完成": ""
    }[t.status] || "";
    const p = d.performance;
    app.innerHTML = `
      <div class="topbar"><div><h2>\${t.title}</h2>
      <div class="sub"><a class="link" href="${ctx}/task/list">← 返回任务列表</a> · 创建于 \${fmt(t.createTime)} · 截止 \${fmt(t.deadline)}</div></div>
      <span class="tag \${STATUS_CLASS[t.status]}" style="font-size:14px;padding:5px 14px">\${t.status}</span></div>
      <div class="panel"><h3>任务说明</h3><p style="font-size:14.5px;line-height:1.7">\${t.content ?? ""}</p>
      <p style="margin-top:10px;font-size:13.5px;color:var(--muted)">发布人：\${t.creatorName ?? "—"} · 优先级：\${t.priority} · 所需技能：\${t.requiredSkill ?? "—"} ·
      负责员工：\${t.assigneeName ? t.assigneeName + "（" + t.assigneeRole + "数字员工）" : "尚未派单"}</p>
      <div class="actions">\${actionHtml}</div></div>
      <div class="grid2">
        <div class="panel"><h3>执行步骤（Worker 留痕）</h3><div class="timeline">
          \${d.steps.map(s => `<div><span class="tt">\${fmt(s.stepTime)}</span>\${s.content}\${s.source === "Vika 同步" ? ' <span class="tag" style="font-size:11px">来源：Vika 同步</span>' : ""}</div>`).join("") || "暂无记录"}</div>
          \${t.vikaSessionId ? `<div class="actions"><span style="font-size:12.5px;color:var(--muted)">Vika 会话：\${t.vikaSessionId}</span>
            <button class="ghost" onclick="post(CTX+'/api/tasks/'+TASK_ID+'/sync-vika').then(r=>{alert(r.data || r.msg);load()})">同步 Vika 记录</button></div>` : ""}
          <div class="actions"><input id="inStep" placeholder="追加一条执行步骤" size="30">
            <button class="ghost" onclick="post(CTX+'/api/tasks/'+TASK_ID+'/steps',{content:document.getElementById('inStep').value}).then(()=>load())">追加步骤</button></div>
          <h3 style="margin-top:16px">协作留言</h3>
          \${d.comments.map(c => `<div class="cmt"><b>\${c.authorName}</b><span>\${fmt(c.createTime)}</span><br>\${c.content}</div>`).join("") || '<p style="color:var(--muted);font-size:13.5px">暂无留言</p>'}
          <textarea class="ta" id="inComment" placeholder="写一条协作留言" style="margin-top:10px"></textarea>
          <div class="actions"><button class="ghost" onclick="post(CTX+'/api/tasks/'+TASK_ID+'/comments',{content:document.getElementById('inComment').value}).then(r=>{if(r.code!==0)alert(r.msg);load()})">发送留言</button></div>
        </div>
        <div>
          <div class="panel"><h3>子任务</h3><ul class="check">
            \${d.subtasks.map(s => `<li class="\${s.done ? "done" : ""}">\${s.done ? "☑" : "☐"} \${s.name}</li>`).join("") || '<li style="color:var(--muted)">接单后由 Worker 拆解</li>'}</ul></div>
          <div class="panel"><h3>产出物</h3><p style="font-size:14.5px">\${t.deliverable ?? "尚未提交"}</p></div>
          \${p ? `<div class="panel"><h3>本单绩效（验收自动结算）</h3><div class="scorebar">
            <div>质量<b>\${p.qualityScore}</b></div><div>效率<b>\${p.efficiencyScore}</b></div>
            <div>业务结果<b>\${p.businessScore}</b></div><div>合规<b>\${p.complianceScore}</b></div>
            <div>成本<b>\${p.costScore}</b></div>
            <div>综合<b style="color:var(--teal)">\${p.totalScore}</b></div></div></div>` : ""}
        </div>
      </div>`;
  });
}
load();
</script>
</body>
</html>
