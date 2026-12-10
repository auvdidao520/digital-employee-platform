<%@ taglib prefix="dep" tagdir="/WEB-INF/tags" %>
<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>智能体控制台 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/agent/list" variant="workspace" />
</aside>
<main class="main" id="app">
  <div class="panel"><div class="skel skel-line w40"></div><div class="skel skel-line w80"></div><div class="skel skel-line w60"></div></div>
</main>
<script>
const CTX = "${ctx}";
const EMP_ID = ${employeeId};
const STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
const STATUS_TAG = { "运行中": "t-doing", "空闲": "t-pending", "已停用": "t-off" };
const TOOL_CATALOG = ["文档检索", "知识库问答", "数据查询", "表格处理", "文档生成", "消息发送", "代码检索", "规则校验", "敏感词检查"];
const DIMS = [["质量", "qualityScore"], ["效率", "efficiencyScore"], ["业务结果", "businessScore"], ["合规", "complianceScore"], ["成本", "costScore"]];
function fmt(dt) { return dt ? String(dt).replace("T", " ").slice(0, 16) : "—"; }

function load() {
  fetch(CTX + "/api/agents/" + EMP_ID).then(r => r.json()).then(res => {
    if (res.code !== 0) { app.innerHTML = "<div class='panel'>" + esc(res.msg) + "</div>"; return; }
    const d = res.data, e = d.employee, c = d.config || {}, p = d.performance || {};
    const latest = p.latest;
    const enabledTools = (c.tools || "").split(",").filter(Boolean);
    app.innerHTML = `
    <div class="topbar"><div><h2>\${esc(e.name)} · 智能体控制台</h2></div>
      <div style="display:flex;gap:10px;align-items:center">
        <a class="btn secondary" style="padding:7px 16px;font-size:13px" href="${ctx}/agent/list"><i data-lucide="arrow-left"></i>智能体管理</a>
        <span class="userchip">\${esc(e.roleType)} · \${esc(e.baseModel || "—")}</span>
      </div></div>
    <div class="panel rv">
      <div class="agent-head"><span class="agent-avatar" style="width:52px;height:52px;font-size:20px">\${esc(e.name.slice(0, 1))}</span>
        <div><b style="font-size:17px">\${esc(e.name)}</b><span>\${esc(e.roleType)}智能体 · Vika：\${e.vikaInstance ? "已绑定 " + esc(e.vikaInstance) : "未绑定（平台内流转）"}</span></div>
        <span class="tag \${esc(STATUS_TAG[e.agentStatus] || "t-pending")}" style="font-size:13px;padding:5px 14px">\${esc(e.agentStatus)}</span></div>
      <div class="skill-tags">\${(e.skills || "").split(",").filter(Boolean).map(s => `<span class="skill-tag">\${esc(s)}</span>`).join("")}</div>
      <div class="agent-stats">
        <div><b>\${esc(e.activeTaskCount)}</b><span>当前任务</span></div>
        <div><b>\${esc(e.todayTaskCount)}</b><span>今日已分配</span></div>
        <div><b>\${esc(e.totalTasks)}</b><span>累计完成</span></div>
        <div><b>\${esc(e.avgScore)}</b><span>平均绩效</span></div>
      </div>
      <div class="actions"><button class="ghost" onclick="toggleEnabled(\${esc(e.agentStatus !== "已停用")})"><i data-lucide="power"></i>\${esc(e.agentStatus === "已停用" ? "启用智能体" : "停用智能体")}</button></div>
    </div>
    <div class="grid2">
      <div class="panel rv"><h3>运行配置</h3>
        <div class="field" style="margin-top:0"><label>系统提示词（system prompt）</label>
          <textarea id="cPrompt" rows="5">\${esc(c.systemPrompt || "")}</textarea></div>
        <div class="field"><label>启用工具</label><div class="tool-grid">
          \${TOOL_CATALOG.map(t => `<label class="tool-item"><input type="checkbox" class="tool-check" value="\${t}" \${esc(enabledTools.includes(t) ? "checked" : "")}>\${t}</label>`).join("")}
        </div></div>
        <div class="field"><label>长期记忆</label>
          <label class="switch-row"><input type="checkbox" id="cMemory" \${esc(c.memoryEnabled ? "checked" : "")}>开启后，任务执行上下文带入历史绩效与近期任务摘要</label></div>
        <div class="form-grid" style="margin-top:16px">
          <div class="field"><label>temperature（<span id="tempVal">\${esc(c.temperature)}</span>）</label>
            <input type="range" id="cTemp" min="0" max="2" step="0.1" value="\${esc(c.temperature)}" oninput="tempVal.textContent=this.value"></div>
          <div class="field"><label>max tokens</label><input type="number" id="cTokens" min="128" max="32768" step="128" value="\${esc(c.maxTokens)}"></div>
          <div class="field"><label>并发上限</label><input type="number" id="cConc" min="1" max="20" value="\${esc(c.concurrencyLimit)}"></div>
          <div class="field"><label>每日任务上限</label><input type="number" id="cDaily" min="1" max="500" value="\${esc(c.dailyTaskLimit)}"></div>
        </div>
        <div class="actions"><button onclick="saveConfig()"><i data-lucide="save"></i>保存配置</button></div>
      </div>
      <div>
        <div class="panel rv"><h3>绩效摘要</h3>
          \${latest ? DIMS.map(([n, k]) => `<div class="scorerow"><span>\${n}</span><div class="pbar"><div class="pbar-fill" data-bar="\${esc(latest[k])}"></div></div><b data-count="\${esc(latest[k])}">0</b></div>`).join("") +
            `<div class="scorerow"><span><b>综合</b></span><div class="pbar"><div class="pbar-fill total" data-bar="\${esc(latest.totalScore)}"></div></div><b data-count="\${esc(latest.totalScore)}" style="color:var(--accent)">0</b></div>
             <p style="font-size:13px;color:var(--muted);margin-top:8px">历次综合分趋势：\${esc((p.trend || []).join(" → ") || "—")}</p>`
          : '<p style="color:var(--muted)">暂无绩效记录</p>'}
        </div>
        <div class="panel rv"><h3>测试运行 <span class="tag t-review" style="margin-left:6px">平台内模拟</span></h3>
          <div style="display:flex;gap:10px">
            <input class="test-input" id="testInput" placeholder="输入一句话，模拟该智能体执行一次">
            <button class="btn" onclick="testRun()"><i data-lucide="play"></i>运行</button>
          </div>
          <div id="testResult"></div>
        </div>
      </div>
    </div>
    <div class="panel rv"><h3>它的任务（\${esc((d.tasks || []).length)}）</h3>
      <table><thead><tr><th>任务</th><th>优先级</th><th>状态</th><th>截止</th><th>得分</th><th>入口</th></tr></thead>
      <tbody>\${(d.tasks || []).map(t => `<tr>
        <td><a class="link" href="${ctx}/task/detail/\${esc(t.id)}">\${esc(t.title)}</a></td><td>\${esc(t.priority)}</td>
        <td><span class="tag \${esc(STATUS_CLASS[t.status])}">\${esc(t.status)}</span></td><td>\${fmt(t.deadline)}</td><td>\${esc(t.score ?? "—")}</td>
        <td><a class="tbtn" href="${ctx}/task/detail/\${esc(t.id)}"><i data-lucide="file-text"></i>协作记录</a><a class="tbtn" href="${ctx}/chat?task=\${esc(t.id)}"><i data-lucide="message-square"></i>会话</a></td></tr>`).join("") ||
        '<tr><td colspan="6" style="color:var(--muted)">暂无任务</td></tr>'}</tbody></table>
    </div>`;
    icons(app); animateBars(app); reveal(document);
  });
}
// 整数配置须整串解析：parseInt 只取前缀，会把 1e2 截成 1、2.9 截成 2 并保存成功（#431）。
// 合法数字（含科学计数法）完整求值；空值、非整数、带尾巴的字符串一律 NaN，保存前拦截。
function parseIntField(id) {
  const raw = document.getElementById(id).value.trim();
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(raw)) return NaN;
  const n = Number(raw);
  return Number.isInteger(n) ? n : NaN;
}
function readConfig() {
  const tools = [...document.querySelectorAll(".tool-check:checked")].map(x => x.value).join(",");
  return { systemPrompt: document.getElementById("cPrompt").value,
    tools: tools, memoryEnabled: document.getElementById("cMemory").checked,
    temperature: parseFloat(document.getElementById("cTemp").value),
    maxTokens: parseIntField("cTokens"),
    concurrencyLimit: parseIntField("cConc"),
    dailyTaskLimit: parseIntField("cDaily") };
}
function saveConfig() {
  const body = readConfig();
  const invalid = [["maxTokens", "max tokens"], ["concurrencyLimit", "并发上限"],
    ["dailyTaskLimit", "每日任务上限"]].find(([k]) => !Number.isInteger(body[k]));
  if (invalid) { alert(invalid[1] + "须填写整数，请检查后重新保存"); return; }
  const submitted = JSON.stringify(body);
  fetch(CTX + "/api/agents/" + EMP_ID + "/config", { method: "PUT",
    headers: { "Content-Type": "application/json" }, body: submitted })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      toast("配置已保存，后续新分配任务按新配置生成快照");
      // 等待回执期间又改了表单时不 load() 重建，未提交的新草稿不能被回执擦掉（#390）
      if (JSON.stringify(readConfig()) === submitted) load();
    }).catch(() => alert("保存请求失败，请检查网络后重试"));
}
function toggleEnabled(currentlyEnabled) {
  fetch(CTX + "/api/agents/" + EMP_ID + "/activation", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !currentlyEnabled }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { alert(res.msg); return; }
      toast(currentlyEnabled ? "智能体已停用" : "智能体已启用"); load();
    });
}
function testRun() {
  const input = document.getElementById("testInput").value.trim();
  if (!input) { alert("先输入一句话"); return; }
  const box = document.getElementById("testResult");
  box.innerHTML = '<div class="skel skel-line" style="margin-top:12px"></div><div class="skel skel-line w80"></div>';
  fetch(CTX + "/api/agents/" + EMP_ID + "/test-run", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) })
    .then(r => r.json()).then(res => {
      if (res.code !== 0) { box.innerHTML = ""; alert(res.msg); return; }
      const d = res.data;
      box.innerHTML = `<div class="test-out"><b>平台内模拟执行</b>（未调用真实模型、未下发 Vika、未产生任务）\n\n\${esc(d.output)}\n\n—— 本次实际引用 ——\n工具：\${esc((d.tools || []).join("、") || "无")}\n记忆上下文：\${esc(d.historyContext)}</div>`;
      icons(box);
    }).catch(() => { box.innerHTML = ""; alert("测试运行请求失败，请检查网络后重试"); });
}
load();
</script>
</body>
</html>
