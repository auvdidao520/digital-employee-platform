<%@ taglib prefix="dep" tagdir="/WEB-INF/tags" %>
<%@ page contentType="text/html;charset=UTF-8" language="java" %>
<%@ taglib prefix="c" uri="http://java.sun.com/jsp/jstl/core" %>
<%@ taglib prefix="fn" uri="http://java.sun.com/jsp/jstl/functions" %>
<c:set var="ctx" value="${pageContext.request.contextPath}"/>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>规则配置 · 数字员工平台</title>
<dep:workspaceAssets contextPath="${ctx}" />
<script>window.icons=window.icons||function(){};window.toast=window.toast||function(){};window.countUp=window.countUp||function(e,t,s){if(e){e.textContent=t+(s||"");}};window.animateBars=window.animateBars||function(r){(r||document).querySelectorAll("[data-bar]").forEach(function(f){f.style.width=f.getAttribute("data-bar")+"%";});(r||document).querySelectorAll("[data-count]").forEach(function(n){n.textContent=n.getAttribute("data-count");});};window.reveal=window.reveal||function(r){(r||document).querySelectorAll(".rv").forEach(function(e){e.classList.add("on");});};</script>
</head>
<body>
<aside class="sidebar">
  <div class="logo"><h1>数字员工平台</h1></div>
  <dep:workspaceNav contextPath="${ctx}" activePath="/rules" variant="workspace" />
  
</aside>
<main class="main">
  <div class="topbar"><div><h2>规则配置</h2></div>
</div>
  <div class="grid2">
    <div class="panel rv"><h3>五维权重</h3><div id="sliders"></div>
      
      <button class="btn" id="saveBtn" type="button" disabled><i data-lucide="save"></i>保存规则</button>
      <button class="btn secondary" id="retryBtn" type="button" hidden>重新加载</button>
      <p id="saveTip" style="font-size:12.5px;color:var(--accent);margin-top:10px"></p></div>
  </div>
  <div class="panel rv"><h3>排行榜</h3>
    <table><thead><tr><th>名次</th><th>员工</th><th>岗位</th><th>预估综合分</th><th>较已保存规则变化</th></tr></thead>
    <tbody id="rankBody"></tbody></table></div>
</main>
<script>
const CTX = "${ctx}";
const NAMES = { quality: "质量", efficiency: "效率", business: "业务结果", compliance: "合规", cost: "成本效益" };
const FIELDS = { quality: "weightQuality", efficiency: "weightEfficiency", business: "weightBusiness", compliance: "weightCompliance", cost: "weightCost" };
const DIMS = { quality: "qualityScore", efficiency: "efficiencyScore", business: "businessScore", compliance: "complianceScore", cost: "costScore" };
let rule = null, ranking = [], w = {}, base = {};
// 预估综合分须与结算同一口径（Issue #297）：以已保存公式为准求值，权重取传入的草稿/已保存权重；
// 公式文法与服务端 validateArithmeticFormula 一致（五维变量、wq/we/wb/wc/wo、数字、四则与括号），
// 公式缺失/非法/结果非 0–100 有限数字时退化为加权平均，与服务端 calcTotal 的降级一致。
function evalFormula(formula, vars) {
  const tokens = String(formula).match(/[A-Za-z][A-Za-z0-9]*|[0-9]{1,9}(?:\.[0-9]{1,9})?|[()+*/-]|\s+/g);
  if (!tokens || tokens.join("") !== String(formula)) throw new Error("公式含不允许的字符");
  let pos = 0;
  const peek = () => { while (pos < tokens.length && /^\s+$/.test(tokens[pos])) pos++; return tokens[pos]; };
  function expr() {
    let v = term();
    for (;;) { const t = peek(); if (t === "+" || t === "-") { pos++; const r = term(); v = t === "+" ? v + r : v - r; } else return v; }
  }
  function term() {
    let v = factor();
    for (;;) { const t = peek(); if (t === "*" || t === "/") { pos++; const r = factor(); v = t === "*" ? v * r : v / r; } else return v; }
  }
  function factor() {
    const t = peek();
    if (t === "(") { pos++; const v = expr(); if (peek() !== ")") throw new Error("公式括号不完整"); pos++; return v; }
    if (t == null) throw new Error("公式不完整");
    pos++;
    if (/^[0-9]/.test(t)) return Number(t);
    if (Object.prototype.hasOwnProperty.call(vars, t)) return vars[t];
    throw new Error("公式含未知变量");
  }
  const value = expr();
  if (peek() != null) throw new Error("公式不完整");
  return value;
}
function totalScore(e, weights) {
  const weighted = () => {
    const sum = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
    return Object.keys(weights).reduce((a, k) => a + e[DIMS[k]] * weights[k], 0) / sum;
  };
  let total;
  try {
    if (!rule || !rule.formula || !String(rule.formula).trim()) throw new Error("无已保存公式");
    total = evalFormula(rule.formula, {
      quality: e.qualityScore, efficiency: e.efficiencyScore, business: e.businessScore,
      compliance: e.complianceScore, cost: e.costScore,
      wq: weights.quality, we: weights.efficiency, wb: weights.business,
      wc: weights.compliance, wo: weights.cost
    });
    if (!Number.isFinite(total) || total < 0 || total > 100) throw new Error("公式结果超出 0–100");
  } catch (_) {
    total = weighted();
  }
  return Math.round(total * 10) / 10;
}
function renderSliders() {
  sliders.innerHTML = Object.keys(w).map(k =>
    `<div class="rule-row"><span>\${esc(NAMES[k])}</span><input type="range" min="0" max="60" value="\${esc(w[k])}" oninput="w.\${k}=+this.value;this.nextElementSibling.value=this.value;render()"><output>\${esc(w[k])}</output></div>`).join("");
}
function render() {
  const rows = ranking.map(e => ({ ...e, total: totalScore(e, w) })).sort((a, b) => b.total - a.total);
  rankBody.innerHTML = rows.map((e, i) => {
    const d = Math.round((e.total - base[e.employeeId]) * 10) / 10;
    return `<tr><td>\${esc(i + 1)}</td><td><b>\${esc(e.employeeName)}</b>\${e.employeeArchived ? "（已归档）" : ""}</td><td>\${esc(e.employeeRole)}</td><td><b style="color:var(--accent)">\${esc(e.total)}</b></td>` +
      `<td style="color:\${esc(d > 0 ? "var(--accent)" : d < 0 ? "var(--red)" : "var(--muted)")}">\${esc(d > 0 ? "+" : "")}\${d}</td></tr>`;
  }).join("");
}
// 权重未加载完成前不许保存（Issue #313）：按钮初始禁用，加载成功才启用；
// 加载失败给明确提示与重新加载入口，草稿 w 为空时绝不发出空配置请求。
function loadRules() {
  saveBtn.disabled = true;
  retryBtn.hidden = true;
  Promise.all([
    fetch(CTX + "/api/rules").then(r => r.json()),
    fetch(CTX + "/api/performance/ranking").then(r => r.json())
  ]).then(([ruleRes, rankRes]) => {
    if (ruleRes.code !== 0 || !ruleRes.data || rankRes.code !== 0 || !Array.isArray(rankRes.data)) {
      throw new Error("规则加载失败");
    }
    rule = ruleRes.data; ranking = rankRes.data;
    Object.keys(FIELDS).forEach(k => w[k] = rule[FIELDS[k]]);
    ranking.forEach(e => base[e.employeeId] = totalScore(e, w));
    renderSliders(); render(); reveal(document);
    saveTip.textContent = "";
    saveBtn.disabled = false;
  }).catch(() => {
    saveTip.textContent = "规则加载失败，尚未读取到已保存权重，不能保存。请重新加载。";
    retryBtn.hidden = false;
    reveal(document);
  });
}
retryBtn.onclick = loadRules;
loadRules();
let saveSeq = 0, confirmedSeq = 0;
saveBtn.onclick = () => {
  if (!rule || saveBtn.disabled || Object.keys(FIELDS).some(k => typeof w[k] !== "number")) return;
  const seq = ++saveSeq;
  const body = {};
  Object.keys(FIELDS).forEach(k => body[FIELDS[k]] = w[k]);
  fetch(CTX + "/api/rules", { method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) }).then(r => r.json()).then(res => {
      if (seq <= confirmedSeq) return; // 旧回执不得覆盖较新的确认状态（Issue #298）
      if (res.code !== 0) { saveTip.textContent = res.msg; return; }
      confirmedSeq = seq;
      rule = res.data;
      // 已保存基线只认回执里的服务端权重；等待期间继续调整的草稿 w 仍是未保存修改
      const saved = {};
      Object.keys(FIELDS).forEach(k => saved[k] = rule[FIELDS[k]]);
      ranking.forEach(e => base[e.employeeId] = totalScore(e, saved));
      render();
      saveTip.textContent = "已保存，之后的验收结算按新规则计算（更新于 " + String(rule.updateTime).replace("T", " ").slice(0, 16) + "）";
      toast("规则已保存");
    }).catch(() => {
      if (seq > confirmedSeq) saveTip.textContent = "保存失败，请检查网络后重试";
    });
};
</script>
</body>
</html>
