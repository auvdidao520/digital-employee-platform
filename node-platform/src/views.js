import { workFollowupHref, workFollowupLimit } from "./work-followups.js";
import { declaredArtifacts } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { scheduleZones, scheduledTime, timeOfDay } from "./daily-schedules.js";
import { terminalObservationLabels, triageFilters, triageHref } from "./task-triage.js";
import { knowledgeHref } from "./private-knowledge.js";
import { historyHref, historyQuery } from "./conversation-history.js";
import { taskReviewNoteLimit } from "./task-reviews.js";
import { dispatchState, dispatchStatusText } from "./dispatch-state.js";
import { employeeRoles, expansionTextLimits } from "./team-expansion.js";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = text => String(text).replace(/[&<>"']/g, char => entities[char]);

const glyphs = {
  space: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  conversation: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  team: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4"/><circle cx="9" cy="7" r="4"/><path d="M16 3a4 4 0 0 1 0 8"/>',
  knowledge: '<path d="M4 3h6a2 2 0 0 1 2 2v16a4 4 0 0 0-4-3H4zm16 0h-6a2 2 0 0 0-2 2v16a4 4 0 0 1 4-3h4z"/>',
  tasks: '<path d="m3 7 2 2 3-4m-5 12 2 2 3-4M12 7h9m-9 10h9"/>',
  bot: '<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 8V4m-4 9h.01m8 0h.01m-7 3h6"/>',
  logout: '<path d="M10 17l5-5-5-5m5 5H3m8-8h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7"/>'
};

function icon(name) {
  return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${glyphs[name]}</svg>`;
}

function document(title, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · 数字员工平台</title>
<link rel="stylesheet" href="/style.css">
<link id="dark-theme" rel="stylesheet" href="/theme-dark.css" media="(prefers-color-scheme: dark)">
<script src="/theme.js"></script>
</head>
<body>${body}</body>
</html>`;
}

function themeControl() {
  return `<fieldset class="theme-control" aria-label="外观">
    ${[["system", "跟随系统"], ["light", "浅色"], ["dark", "深色"]].map(([value, label]) =>
      `<label class="theme-choice"><input type="radio" name="theme" autocomplete="off" value="${value}"${value === "system" ? " checked" : ""}><span>${label}</span></label>`
    ).join("")}
  </fieldset>`;
}

export function loginPage(error = "") {
  return document("登录", `
<main class="panel login-wrap">
  <p class="brand">DIGITAL EMPLOYEE PLATFORM</p>
  <h1>数字员工任务协作<br>与绩效评估平台</h1>
  <form method="post" action="/login">
    <div class="field"><label for="username">账号</label>
      <input id="username" name="username" autocomplete="username" autocapitalize="none" required maxlength="32" placeholder="请输入账号"></div>
    <div class="field"><label for="password">密码</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128" placeholder="请输入密码"></div>
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    <button class="btn" type="submit">登录</button>
  </form>
  ${themeControl()}
</main>`);
}

const navigation = [
  ["/space", "个人空间", "space"], ["/conversations", "会话", "conversation"],
  ["/team", "我的团队", "team"], ["/tasks", "任务看板", "tasks"],
  ["/knowledge", "知识库", "knowledge"]
];

// Original JSP layout: sidebar, content topbar, panels. Unsupported legacy
// routes are deliberately absent, not links to stub pages.
function workspacePage(principal, active, heading, content) {
  return document(heading, `
<div class="workspace">
  <aside class="sidebar">
    <div class="logo">数字员工平台</div>
    <nav class="workspace-nav" aria-label="工作台">
      ${navigation.map(([href, label, glyph]) => `<a href="${href}"${href === active ? ' aria-current="page"' : ""}>${icon(glyph)}<span>${label}</span></a>`).join("")}
    </nav>
    <form method="post" action="/logout"><button type="submit" class="sign-out">${icon("logout")}<span>退出登录</span></button></form>
  </aside>
  <main class="main">
    <header class="topbar">
      <h1>${escape(heading)}</h1>
      ${themeControl()}
      <span class="userchip">${escape(principal.displayName)}</span>
    </header>
    <div class="content">${content}</div>
  </main>
</div>`);
}

export function spacePage(principal, space) {
  return workspacePage(principal, "/space", space.name, `
<section class="panel">
  <h2>账号信息</h2>
  <dl>
    <div><dt>姓名</dt><dd>${escape(principal.displayName)}</dd></div>
    <div><dt>账号</dt><dd>${escape(principal.username)}</dd></div>
  </dl>
<p><a class="conversation-link" href="/account/password">修改密码</a></p>
<p><a class="conversation-link" href="/exports">导出个人记录</a></p></section>`);
}

export function changePasswordPage(principal, error = "") {
  return workspacePage(principal, "/space", "修改密码", `<section class="panel">
    <p>修改成功后，此账号的其他登录会话也会退出。请用新密码重新登录。</p>
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    <form method="post" action="/account/password">
      <div class="field"><label for="currentPassword">当前密码</label>
        <input id="currentPassword" name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required></div>
      <div class="field"><label for="newPassword">新密码</label>
        <input id="newPassword" name="newPassword" type="password" autocomplete="new-password" maxlength="128" required></div>
      <div class="field"><label for="confirmPassword">确认新密码</label>
        <input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" maxlength="128" required></div>
      <button class="btn" type="submit">保存新密码</button>
    </form>
    <p><a class="conversation-link" href="/space">返回个人空间</a></p>
  </section>`);
}

function quotaText(capacity) {
  return capacity?.quota == null ? "未设置员工上限" : `员工额度 ${capacity.used} / ${capacity.quota}`;
}

const teamMemberStatus = ({ dispatchEligible, role, bindingState, dispatchPaused, leaderCapability }) => {
  if (role === "employee" && bindingState === "pending_verification" && dispatchPaused) {
    return ["已暂停派工", "tag-pending", "不会发送新工单或追问。已发任务、报告与历史记录保留。"];
  }
  if (dispatchEligible) return ["可派工", "tag-ready", "当前绑定已获派工授权。"];
  if (bindingState === "archived") return ["已归档", "tag-pending", "保留历史记录，不接受新的派工。"];
  if (!bindingState) return ["待绑定", "tag-wait", "登记 Vika 实例后才能验证。"];
  if (role === "leader") {
    if (leaderCapability==="plans") return ["已授权协作", "tag-ready", "领导可在批准后派工并浏览计划进展。"];
    if (leaderCapability==="summary") return ["已授权汇总", "tag-ready", "领导可读取团队进展，尚未获得派工授权。"];
    return ["待验证", "tag-wait", "仍可查看团队已有进度；领导工具未获授权。"];
  }
  return ["待验证", "tag-wait", "需要宿主验证并批准当前实例。"];
};

export function recordExportPage(principal, error = "") {
  return workspacePage(principal, "/space", "导出个人记录", `<section class="panel">
    <h2>导出会话与任务索引</h2>
    <p>JSON 文件仅包含本空间的任务公开编号、负责员工、已确认状态及验收结论。不包含标题、指令、报告正文、验收理由、附件或实例配置。</p>
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    <form method="post" action="/exports">
      <button class="btn" type="submit">下载个人记录</button>
    </form>
    <p><a class="conversation-link" href="/space">返回个人空间</a></p>
  </section>`);
}

export function teamPage(principal, data, error = "") {
  if (!data) return workspacePage(principal, "/team", "我的团队",
    '<section class="panel"><p class="error" role="alert">暂时无法加载团队，请稍后刷新。</p></section>');
  const { members, capacity, canReview, profile } = data;
  const contents = members.length ? `<ul class="board-grid">${members.map(member => {
      const [status, tag, explanation] = teamMemberStatus(member);
      return `<li class="panel team-card">
        <div class="emp-card">
          <span class="avatar">${icon("bot")}</span>
          <div class="emp-id"><strong>${escape(member.name)}</strong><small>${member.role === "leader" ? "数字领导" : "数字员工"}</small></div>
          <span class="tag ${tag}">${status}</span>
        </div>
        <p class="list-note">${explanation}
          ${member.role==="employee" && member.bindingGeneration ? `当前实例为第 ${member.bindingGeneration} 代。` : ""}
        </p>
        ${member.role === "leader" ? '<a class="conversation-link" href="/team/leader">查看团队进度</a>' : ""}
        ${member.dispatchEligible ? `<a class="conversation-link" href="/conversations?employee=${member.id}" aria-label="向${escape(member.name)}发起派工">发起派工</a>` : ""}
        ${member.role==="employee" && member.bindingState==="pending_verification" ? `<form method="post" action="/team/availability">
          <input type="hidden" name="member" value="${member.id}"><input type="hidden" name="generation" value="${member.bindingGeneration}">
          <button class="mini" name="action" value="${member.dispatchPaused ? "resume" : "pause"}" type="submit">
            ${member.dispatchPaused ? "恢复接收新工单" : "暂停接收新工单"}</button>
        </form>` : ""}
      </li>`;
    }).join("")}</ul>` : '<section class="panel"><p class="empty-state">你的团队还没有成员。实例登记后会在这里显示。</p></section>';
  return workspacePage(principal, "/team", "我的团队", `<section class="panel">
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    <div class="panel-header"><h2>员工名额</h2><a class="conversation-link" href="/team/expansion">增员申请</a></div>
    <p class="list-note">${quotaText(capacity)}，数字领导不计入。</p>
    ${profile ? `<p>团队模板：<strong>${escape(profile.label)}</strong> · ${profile.manualQuota ? "账号独立额度" : "模板默认额度"}</p>` : ""}
    ${canReview ? '<a class="conversation-link" href="/team/review">增员审批</a>' : ""}
      <p class="list-note"><a class="conversation-link" href="/team/evidence">员工交付证据</a></p>
</section>${contents}`);
}

const leaderEvidenceLabels = {
  unconfirmed:"接收未确认", awaitingReport:"已接收，待报告", reports:"已记录报告",
  endedWithoutReport:"已核验结束或退回，未报告", ownerAccepted:"已验收", ownerReturned:"验收退回"
};

function leaderEvidenceCounts(counts) {
  return `<dl>${Object.entries(leaderEvidenceLabels).map(([key,label])=>
    `<div><dt>${label}</dt><dd>${counts[key]}</dd></div>`).join("")}</dl>`;
}

export function leaderSummaryPage(principal, summary, failed = false, plansEnabled = false) {
  const contents = failed ? '<p class="error" role="alert">暂时无法读取汇总。</p><a class="conversation-link" href="/team/leader">重试读取</a>'
    : !summary ? '<p class="empty-state">此空间尚未登记数字领导。</p>'
    : `<h2>${escape(summary.leader.name)}</h2>
      <p>${summary.partial ? "部分任务已有报告，仍有待处理或无结果的任务。" :
        summary.hasProgress ? "以下仅反映已核验的派工记录。" : "目前没有需要汇总的派工记录。"}</p>
      ${summary.hasProgress ? leaderEvidenceCounts(summary.counts) : ""}
      ${summary.employees.length ? `<ul class="board-grid">${summary.employees.map(employee =>
        `<li class="panel task-evidence"><strong>${escape(employee.name)}</strong>${leaderEvidenceCounts(employee)}</li>`).join("")}</ul>` : ""}
      <p class="list-note">汇总不展示工单正文，也不根据接收回执判断完成。详细工单仍在任务看板。</p>
      <p><a class="conversation-link" href="${escape(summary.tasksPath)}">查看任务看板</a></p>`;
  return workspacePage(principal, "/team", "数字领导 · 团队进度", `<section class="panel task-evidence">
    ${contents}${summary && plansEnabled ? '<p><a class="conversation-link" href="/team/leader/plans">打开派工计划</a></p>' : ""}<a class="conversation-link" href="/team">返回我的团队</a></section>`);
}

export function leaderPlansPage(principal, { goals = [], goal = null, unavailable = false, error = "", employeeNames = null } = {}) {
  const link = "/team/leader/plans";
  const note = error ? `<p class="error" role="alert">${escape(error)}</p>` : "";
  const stepLabels = {
    ready:"待派工", paused:"员工暂停接单", blocked:"等待前置报告", unconfirmed:"接收未确认",
    accepted:"已接收，待报告", reported:"已核验报告", ended:"已结束，未报告"
  };
  const returned = goal?.steps.filter(step=>step.state==="reported").length ?? 0;
  const progress = goal?.approved ? `<p>${returned} / ${goal.steps.length} 步有核验报告。${
    returned===goal.steps.length ? "可在任务看板验收。" : "未交齐，不算全部完成。"
  }</p>` : "";
  const sections = unavailable ? "" : goal ? `<h2>${escape(goal.title)}</h2>
    <p>最多 ${goal.budget} 步 · ${goal.approved ? "已批准" : (goal.steps.length ? "待批准 · 版本 " + goal.version : "等待领导提交方案")}</p>${progress}
    ${goal.steps.length ? `<ol>${goal.steps.map(step => `<li class="panel task-evidence">
      <strong>${escape(step.id)} · ${escape(employeeNames?.get(step.employee) ?? "员工编号 " + step.employee)}</strong>
      <p>${escape(step.text)}</p><p>依赖：${step.dependsOn.length ? escape(step.dependsOn.join("、")) : "无"}</p>
      ${step.state ? `<p>${stepLabels[step.state]}</p>` : ""}
      ${step.state === "paused" ? '<p class="list-note">恢复接单后即可派发，无需重新绑定。</p>' : ""}
      ${step.anchor ? `<p><a class="conversation-link" href="/tasks/detail?anchor=${escape(step.anchor)}&amp;leaderGoal=${escape(goal.id)}">查看原工单</a></p>` : ""}
      ${["ready","unconfirmed"].includes(step.state) ? `<form method="post" action="${link}/dispatch">
        <input type="hidden" name="id" value="${escape(goal.id)}"><input type="hidden" name="step" value="${escape(step.id)}">
        <button type="submit">${step.state === "ready" ? "派发这一步" : "重试原工单"}</button>
      </form>` : ""}
      </li>`).join("")}</ol>` : ""}
    ${!goal.approved && goal.steps.length ? `<form method="post" action="${link}/approve">
      <input type="hidden" name="id" value="${escape(goal.id)}"><input type="hidden" name="version" value="${goal.version}">
      <button type="submit">批准这个版本</button>
      <p class="list-note">批准后，数字领导可按此版本派工。平台只在前置步骤有核验报告后放行后续步骤，不会更换指定员工。</p></form>` : ""}
    <p><a class="conversation-link" href="${link}">返回派工计划</a></p>` : `
    <form method="post" action="${link}" class="dispatch-compose">
      <div class="field"><label for="leader-goal-title">要完成什么</label>
      <textarea id="leader-goal-title" name="title" maxlength="240" rows="3" required></textarea></div>
      <div class="field"><label for="leader-goal-budget">最多分几步</label>
      <input id="leader-goal-budget" name="budget" type="number" min="1" max="8" step="1" value="3" required></div>
      <button type="submit">新建目标</button>
    </form>
    <h2>最近计划</h2>${goals.length ? `<ul class="board-grid">${goals.map(item =>
      `<li class="panel task-evidence"><a class="conversation-link" href="${link}?id=${escape(item.id)}">${escape(item.title)}</a>
      <p>${item.approved ? "已批准" : item.hasDraft ? "待批准" : "等待方案"}</p></li>`).join("")}</ul>`
      : '<p class="empty-state">还没有派工计划。</p>'}`;
  return workspacePage(principal, "/team", "数字领导 · 派工计划", `<section class="panel task-evidence">
    ${note}${sections}<p><a class="conversation-link" href="/team/leader">返回团队进度</a></p>
  </section>`);
}

export function employeeEvidencePage(principal, data, error, retryHref = "/team/evidence") {
  const status = { accepted: "已验收", returned: "已退回" };
  const section = data ? `<form method="get" action="/team/evidence" class="dispatch-compose">
    <div class="field"><label for="evidence-employee">按员工筛选</label>
    <select id="evidence-employee" name="employee">
      <option value="all">全部员工</option>
      ${data.roster.map(({ id, name }) => `<option value="${id}"${id === data.employee ? " selected" : ""}>${escape(name)}</option>`).join("")}
    </select></div><button class="btn" type="submit">查看</button>
  </form>
  <p class="list-note">只统计已确认的接收、报告与人工验收记录，不生成分数。</p>
  ${data.totals.length ? `<ul class="board-grid">${data.totals.map(row => `<li class="panel task-evidence">
    <strong>${escape(row.name)}</strong>
    ${row.accepted ? `<dl><div><dt>已接收</dt><dd>${row.accepted}</dd></div>
      <div><dt>已记录报告</dt><dd>${row.reports}</dd></div>
      <div><dt>已验收</dt><dd>${row.approved}</dd></div>
      <div><dt>已退回</dt><dd>${row.returned}</dd></div></dl>` : '<p>暂无可核对的派工证据。</p>'}</li>`).join("")}</ul>` : "<p>暂无数字员工。</p>"}
  <h2>近期派工中已记录报告的样本</h2>
  ${data.samples.length ? `<ul class="conversation-entries">${data.samples.map(item => `<li>
    <a href="/tasks/detail?${escape(new URLSearchParams({ anchor: item.anchor, evidenceEmployee:String(data.employee ?? "all") }).toString())}">
      <strong>${escape(item.title)}</strong><span>${escape(item.name)} · ${status[item.decision] ?? "未验收"}</span></a></li>`).join("")}</ul>`
    : '<p class="empty-state">暂无已记录的报告样本。</p>'}` : `<p class="error" role="alert">${escape(error)}</p>
      <a class="conversation-link" href="${escape(retryHref)}">重新打开员工证据</a>`;
  return workspacePage(principal, "/team", "员工交付证据", `<section class="panel">${section}
    <p><a class="conversation-link" href="/team">返回我的团队</a></p></section>`);
}

const requestStates = { pending: "待审批", approved: "已批准", rejected: "已驳回" };

function expansionTextField(id, name, label, value) {
  const max = expansionTextLimits[name];
  return `<div class="field"><label for="${id}">${label}</label>
    <input id="${id}" name="${name}" pattern=".{1,${max}}" title="最多 ${max} 字"
      aria-describedby="${id}-hint" value="${escape(value ?? "")}" required>
    <small id="${id}-hint">最多 ${max} 字</small></div>`;
}

export function expansionPage(principal, data, input = {}, error = "") {
  const profile = data?.profile;
  const chosenRole = input.role ?? profile?.role;
  const suggested = profile ? `<details><summary>${escape(profile.label)}团队的常见员工职责</summary>
    <ul>${profile.examples.map(([role,purpose])=>`<li><strong>${escape(role)}</strong>：${escape(purpose)}</li>`).join("")}</ul>
    <p class="list-note">仅供填写申请参考，不自动创建或绑定员工。</p></details>` : "";
  const contents = data ? `<p class="list-note">${quotaText(data.capacity)}，数字领导不计入。</p>${suggested}
    <form class="dispatch-compose" method="post" action="/team/expansion">
      ${expansionTextField("employee-name", "name", "员工名称", input.name)}
      <div class="field"><label for="employee-role">岗位</label>
        <select id="employee-role" name="role" required>
          <option value="">请选择</option>
          ${Object.entries(employeeRoles).map(([key, label]) =>
            `<option value="${key}"${chosenRole === key ? " selected" : ""}>${label}</option>`).join("")}
        </select></div>
      ${expansionTextField("employee-purpose", "purpose", "具体用途", input.purpose)}
      <button class="btn" type="submit">提交增员申请</button>
    </form>
    <h2>申请记录</h2>
    ${data.requests.length ? `<ul class="conversation-entries">${data.requests.map(item =>
      `<li><div class="expansion-record"><strong>${escape(item.name)}</strong>
      <span>${employeeRoles[item.role]} · ${requestStates[item.state]}</span><p>${escape(item.purpose)}</p></div></li>`).join("")}</ul>`
      : '<p class="empty-state">暂无增员申请。</p>'}` : '<p class="error" role="alert">暂时无法读取增员申请。</p>';
  return workspacePage(principal, "/team", "增员申请", `<section class="panel">
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    ${contents}
    <a class="conversation-link" href="/team">返回我的团队</a>
  </section>`);
}

export function expansionReviewPage(principal, requests, error = "") {
  const controls = item => `<form class="review-actions" method="post" action="/team/review" aria-label="审批 ${escape(item.name)}">
    <input type="hidden" name="id" value="${item.id}">
    <button class="btn" type="submit" name="decision" value="approved">批准</button>
    <button class="mini" type="submit" name="decision" value="rejected">驳回</button>
  </form>`;
  const contents = requests === null ? '<p><a href="/team/review">重新打开审批队列</a></p>' : requests.length ? `<ul class="conversation-entries">${requests.map(item =>
    `<li><div class="expansion-record"><strong>${escape(item.name)}</strong> <span>${employeeRoles[item.role]}</span>
    <p>申请账号：${escape(item.username)}</p><p>${quotaText(item)}</p><p>用途：${escape(item.purpose)}</p>
    ${controls(item)}</div></li>`).join("")}</ul>` : '<p class="empty-state">没有待审批的增员申请。</p>';
  return workspacePage(principal, "/team", "增员审批", `<section class="panel">
    <p class="list-note">批准只登记待绑定员工，不启动实例。自己的申请需由其他管理员处理。</p>
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    ${contents}
    <a class="conversation-link" href="/team">返回我的团队</a>
  </section>`);
}

const knowledgeUnavailable = '<p class="error" role="alert">暂时无法读取知识库，请稍后刷新。</p>';

export function knowledgePage(principal, data, query = "", mayImport = false, mayGrant = false) {
  const form = data.state === "disabled" ? "" : `<form class="dispatch-compose" method="get" action="/knowledge">
    <div class="field"><label for="knowledge-query">搜索资料</label>
      <input id="knowledge-query" name="q" value="${escape(query)}" pattern=".{0,160}"></div>
    <button class="btn" type="submit">搜索</button>
    ${query ? '<a class="conversation-link" href="/knowledge">清空搜索</a>' : ""}
  </form>`;
  const contents = data.state === "disabled" ? '<p class="empty-state">此账号尚未开通知识库。</p>'
    : data.state === "invalid" ? '<p class="error" role="alert">请输入不超过 160 字的搜索词。</p>'
    : data.state === "unavailable" ? `${knowledgeUnavailable}<a class="conversation-link" href="${escape(knowledgeHref(query))}">重试读取资料</a>`
    : data.files.length ? `<ul class="conversation-entries">${data.files.map(({ name, title, summary }) =>
      `<li><div class="expansion-record">
        <a href="${escape(knowledgeHref(query, name))}"><strong>${escape(title ?? name)}</strong></a>
        ${summary ? `<details><summary>查看摘要</summary><p>${escape(summary)}</p></details>` : ""}
      </div></li>`).join("")}</ul>`
      : `<p class="empty-state">${query ? "没有匹配的资料。" : "知识库暂时没有资料。"}</p>`;
  return workspacePage(principal, "/knowledge", "知识库", `<section class="panel">
    <div class="panel-header"><h2>私有资料</h2>
    ${mayImport ? '<a class="conversation-link" href="/knowledge/import">导入资料</a>' : ""}</div>${form}${mayGrant ? '<p><a class="conversation-link" href="/knowledge/member-access">管理成员读取权限</a></p>' : ""}${contents}
  </section>`);
}

export function memberKnowledgePage(principal, members, error = "") {
  return workspacePage(principal,"/knowledge","知识库 · 成员权限",`<section class="panel task-evidence">
    ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    <p>默认为不授权。开启后，该数字成员可以读取此账号知识库的资料，不能新增、改写或访问其他账号。撤销不会删除已进入既有会话的内容。</p>
    ${members.length ? `<ul class="board-grid">${members.map(member=>`<li class="panel task-evidence">
      <strong>${escape(member.name)}</strong><p>${member.role==="leader"?"数字领导":"数字员工"} · ${member.granted?"已授权读取":"未授权"}</p>
      <form method="post" action="/knowledge/member-access">
        <input type="hidden" name="member" value="${member.id}"><input type="hidden" name="action" value="${member.granted?"revoke":"grant"}">
        <button type="submit">${member.granted?"撤销读取权限":"允许读取整个个人知识库"}</button>
      </form></li>`).join("")}</ul>` : '<p class="empty-state">暂无支持知识库读取的成员实例。</p>'}
    <p><a class="conversation-link" href="/knowledge">返回知识库</a></p></section>`);
}

export function knowledgeFilePage(principal, name, data, query = "") {
  const contents = data.state === "ready" ? `<h2>${escape(name)}</h2><div class="dispatch-original"><pre>${escape(data.body)}</pre></div>`
    : data.state === "unavailable" ? knowledgeUnavailable
      : '<p class="empty-state">资料不存在或不可访问。</p>';
  return workspacePage(principal, "/knowledge", "资料预览", `<section class="panel">
    ${contents}<a class="conversation-link" href="${escape(knowledgeHref(query))}">返回知识库</a>
  </section>`);
}

const knowledgeStates = { processing: "处理中", failed: "导入未确认，可重试", uncertain: "上游未确认，可能仍在处理", indexed: "已导入并建索引" };

export function knowledgeImportPage(principal, data) {
  const { denied, missing, ticket, entry, recent, nextTicket, message } = data;
  const statePanel = entry ? `<h2>${escape(entry.title)}</h2><p>${knowledgeStates[entry.state]}</p>
    ${entry.mayRetry ? `<form method="post" action="/knowledge/import/retry">
      <input type="hidden" name="ticket" value="${escape(ticket)}">
      <button class="btn" type="submit">重试本次文件</button></form>` : ""}
    ${entry.state === "indexed" ? `<a class="conversation-link" href="/knowledge/detail?file=${encodeURIComponent(entry.file)}">预览已导入资料</a>` : ""}
    ${entry.state === "processing" || (entry.state === "uncertain" && !entry.mayRetry) ? `<a href="/knowledge/import?ticket=${escape(ticket)}">刷新导入状态</a>` : ""}` : "";
  const content = denied ? '<p role="alert">当前账号没有资料导入权限。</p>'
    : missing ? '<p>导入记录不存在或不可访问。</p>' : `
    ${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}
    ${statePanel}
    <form class="dispatch-compose" method="post" enctype="multipart/form-data" action="/knowledge/import">
      <input type="hidden" name="ticket" value="${escape(nextTicket)}">
      <div class="field"><label for="knowledge-file">选择 UTF-8 文本文件（最多 4 KiB）</label>
      <input id="knowledge-file" name="file" type="file" accept=".txt,.md" required></div>
      <button class="btn" type="submit">开始导入</button>
    </form>
    <h2>最近导入</h2>
    ${recent.length ? `<ul class="conversation-entries">${recent.map(item =>
      `<li><a href="/knowledge/import?ticket=${escape(item.id)}"><strong>${escape(item.title)}</strong>
        <span>${knowledgeStates[item.state]}</span></a></li>`).join("")}</ul>` : '<p>没有导入记录。</p>'}`;
  return workspacePage(principal, "/knowledge", "导入资料", `<section class="panel">${content}
    <a class="conversation-link" href="/knowledge">返回知识库</a></section>`);
}

export function tasksPage(principal, data) {
  const drafts = data?.drafts ?? null;
  let contents;
  if (drafts === null) {
    contents = '<p class="error" role="alert">暂时无法加载任务看板，请稍后刷新。</p>';
  } else if (!drafts.length) {
    contents = '<p class="empty-state">目前没有派工草稿。</p>';
  } else {
    contents = `<div id="draft-filter" class="draft-filter" role="search" aria-label="筛选派工草稿" hidden>
  <label for="draft-query">查找草稿</label>
  <input type="search" id="draft-query" maxlength="200" placeholder="按标题或员工查找" aria-controls="draft-table" />
  <button type="button" class="mini" aria-label="清除查找" disabled>清除</button>
  <output for="draft-query" role="status" aria-live="polite"></output>
</div>
<table id="draft-table" aria-label="未发送的派工草稿">
  <thead><tr><th scope="col">任务</th><th scope="col">负责员工</th><th scope="col">状态</th></tr></thead>
  <tbody>${drafts.map(draft => `
  <tr><td><strong>${escape(draft.title)}</strong></td><td>${escape(draft.assignee)}</td><td><span class="tag tag-pending">未发送</span></td></tr>`).join("")}</tbody>
</table>
<p id="draft-no-match" class="empty-state filter-empty" hidden>没有匹配的草稿。</p>
<script src="/tasks-filter.js" defer></script>`;
  }
  return workspacePage(principal, "/tasks", "任务看板", `
<section class="panel">
  <div class="panel-header"><h2>派工草稿</h2>${drafts?.length ? '<p class="list-note">最近 50 条</p>' : ""}</div>
  ${contents}
</section>
${data ? `<section class="panel task-evidence">
  <div class="panel-header"><h2>派工与回传</h2><div><a class="conversation-link" href="/tasks/triage">处理派工异常</a> · <a class="conversation-link" href="/tasks/schedules">定时任务</a></div></div>
  ${data.records.length ? `<ul class="conversation-entries">${data.records.map(record =>
    `<li><a href="/tasks/detail?anchor=${record.anchor}"><strong>${escape(record.title)}</strong>
    <span>${escape(record.assignee)} · ${statusLabel(record)}</span></a></li>`).join("")}</ul>`
    : '<p class="empty-state">暂无派工记录。</p>'}
  ${data.records.length ? pollStatusMarkup : ""}
</section>` : ""}`);
}

export function tasksTriagePage(principal, data, filter) {
  const list = !data ? `<p class="error" role="alert">暂时无法读取派工异常。</p>
    <a class="conversation-link" href="${escape(triageHref(filter))}">重新核对</a>`
    : data.entries.length ? `<ul class="conversation-entries">${data.entries.map(entry => {
      const path = entry.accepted ? "/tasks/detail" : "/conversations/detail";
      return `<li><a href="${path}?${escape(new URLSearchParams({ anchor:entry.anchor,triage:filter }).toString())}">
        <strong>${escape(entry.title)}</strong><span>${escape(entry.assignee)} · ${escape(entry.label)}${entry.observedAt == null ? "" : " · 核验于 " + new Date(entry.observedAt).toISOString().slice(0,16).replace("T"," ") + " UTC"}</span></a></li>`;
    }).join("")}</ul>` : '<p class="empty-state">没有匹配的派工异常。</p>';
  return workspacePage(principal, "/tasks", "派工异常", `<section class="panel">
    <form class="dispatch-compose" method="get" action="/tasks/triage">
      <div class="field"><label for="triage-filter">异常类型</label><select id="triage-filter" name="filter">
        ${[...triageFilters].map(([value,label])=>`<option value="${value}"${value===filter?' selected':""}>${label}</option>`).join("")}
      </select></div><button class="btn" type="submit">应用筛选</button>
    </form>
    <p class="list-note">接收未确认不等于执行失败。只允许按原编号和原实例核对或重试。</p>
    ${list}${data?.hasMore ? '<p class="list-note">仅显示最近 50 条；更早记录可在会话历史查询。</p>' : ""}
    <a class="conversation-link" href="/tasks">返回任务看板</a>
  </section>`);
}

const scheduleRunLabels = {
  triggered:"已触发，等待提交",accepted:"实例已接收",unconfirmed:"接收未确认",
  "target-unavailable":"原实例不可用",rejected:"派工已被拒绝",conflict:"原派工冲突",
  reported:"已记录结果","owner-accepted":"已人工验收","owner-returned":"已退回，未重新派工",
  "handed-back":"原实例确认退回任务",stopped:"原实例已确认停止",
  "ended-without-result":"原实例已结束，未给出成功报告"
};

export function schedulesPage(principal, data, { edit, message, schedulesEnabled }) {
  const editId=edit?.id ?? "";
  const text=edit?.instruction ?? "";
  const time=edit?.time ?? (edit?.minuteOfDay === undefined ? "09:00" : timeOfDay(edit.minuteOfDay));
  const zone=edit?.zone ?? "Asia/Shanghai";
  const options=[...scheduleZones].map(([id])=>`<option value="${id}"${id===zone?" selected":""}>${id==="UTC"?"UTC":"北京时间 (UTC+8)"}</option>`).join("");
  const form = data?.employees.length ? `<form class="dispatch-compose" method="post" action="/tasks/schedules">
    <input type="hidden" name="id" value="${editId}">
    <div class="field"><label for="schedule-member">执行员工</label><select id="schedule-member" name="member" required>
      <option value="">请选择</option>${data.employees.map(employee=>`<option value="${employee.memberId}"${employee.memberId===edit?.memberId?" selected":""}>${escape(employee.name)}</option>`).join("")}
    </select></div>
    <div class="field"><label for="schedule-time">每天运行时间</label><input id="schedule-time" name="time" type="time" value="${escape(time)}" required></div>
    <div class="field"><label for="schedule-zone">时区</label><select id="schedule-zone" name="zone">${options}</select></div>
    <div class="field"><label for="schedule-instruction">派工内容</label><textarea id="schedule-instruction" name="instruction" rows="4" maxlength="6000" required>
${escape(text)}</textarea></div>
    <button class="btn" type="submit">保存计划</button>
    ${editId ? '<a class="conversation-link" href="/tasks/schedules">取消编辑</a>' : ""}
  </form>` : `<p class="empty-state">暂无可派工员工。可查看或暂停已有计划。</p>
    ${text ? `<p>未保存的派工内容：</p><div class="dispatch-original"><pre>${escape(text)}</pre></div>` : ""}`;
  const contents=data ? `${schedulesEnabled ? "" : '<p class="list-note">本服务的定时运行器未启用，保存计划不会立即执行。</p>'}
    <h2>${editId ? "编辑计划" : "新建每日计划"}</h2>
    ${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}${form}
    <h2>计划列表</h2>
    ${data.plans.length ? `<ul class="conversation-entries">${data.plans.map(plan=>`<li><div class="expansion-record">
      <strong>${escape(plan.instruction.split(/\r?\n/,1)[0].slice(0,80))}</strong>
      <p>${escape(plan.employee)} · 每天 ${timeOfDay(plan.minuteOfDay)} ${plan.zone==="UTC"?"UTC":"北京时间"}</p>
      <p>${plan.targetAvailable===false
        ? (plan.paused?"已暂停 · ":"")+"原实例不可用，未改派；请编辑计划并明确保存新目标"
        : plan.paused?"已暂停":"下次触发："+scheduledTime(plan.nextDue,plan.zone)}</p>
      <a class="conversation-link" href="/tasks/schedules?edit=${plan.id}">编辑计划</a>
      <form method="post" action="/tasks/schedules/pause">
        <input type="hidden" name="id" value="${plan.id}">
        <button class="mini" type="submit" name="operation" value="${plan.paused?"resume":"pause"}">${plan.paused?"继续计划":"暂停计划"}</button>
      </form>
    </div></li>`).join("")}</ul>` : '<p class="empty-state">尚未创建计划。</p>'}
    <p class="list-note">暂停不撤回已触发的工单。服务恢复后，每个计划最多补触发一次最近错过的时间。</p>
    <h2 id="schedule-runs">执行记录</h2>
    ${data.runs.length ? `<ul class="conversation-entries">${data.runs.map(run=>{
      const label=scheduleRunLabels[run.status];
      const path=["unconfirmed","rejected","conflict","target-unavailable","triggered"].includes(run.status)?"/conversations/detail":"/tasks/detail";
      // due/triggeredAt are stored in UTC; show both in Beijing time so a
      // catch-up run after downtime is not mistaken for an on-time trigger.
      // The runner polls every second, so a gap of a minute or more means
      // the slot was missed and later caught up.
      const actual=Number.isFinite(run.triggeredAt)
        ? ` · 实际触发 ${scheduledTime(run.triggeredAt,"Asia/Shanghai")}${run.triggeredAt-run.due>=60_000?"（补跑）":""}` : "";
      return `<li><div class="expansion-record">
        <strong>${escape(run.employee)}</strong>
        <p>计划触发 ${scheduledTime(run.due,"Asia/Shanghai")}${actual} · ${label}</p>
        ${run.anchor ? `<a class="conversation-link" href="${path}?${escape(new URLSearchParams({anchor:run.anchor,schedule:"runs"}).toString())}">查看原工单</a>` : ""}
      </div></li>`;
    }).join("")}</ul>` : '<p class="empty-state">暂无执行记录。</p>'}`
    : `<p class="error" role="alert">暂时无法读取定时任务。${message ? " " + escape(message) : ""}</p><a class="conversation-link" href="/tasks/schedules">重新打开</a>`;
  return workspacePage(principal,"/tasks","定时任务",`<section class="panel">
    ${contents}<p><a class="conversation-link" href="/tasks">返回任务看板</a></p>
  </section>`);
}

const pollStatusMarkup = '<p id="dispatch-status-notice" class="list-note" role="status"></p>' +
  '<script src="/dispatch-status-browser.js" type="module"></script>';

function statusLabel(record, kind = "summary", live = true) {
  const label = dispatchStatusText(dispatchState(record), kind);
  if (!live) return label;
  return `<span data-dispatch-status="${escape(record.anchor)}" data-dispatch-status-kind="${kind}">${label}</span>`;
}

function artifactHref(anchor,back,fileId) {
  const params=new URLSearchParams({anchor});
  if (back) params.set(back.name,back.value);
  if (fileId) params.set("file",fileId);
  return "/tasks/artifacts?"+params;
}

const followupLabels={
  reserved:"接收未确认",queued:"已入队，尚未核实续接",running:"已在原工单续接",
  ended:"原工单本轮已结束，未有成功报告",mismatch:"无法证明属于原工单，本轮结果未归入",
  conflict:"原工单发生变化，未改投",result:"已保存原工单的本轮结果",rejected:"原实例明确未接收，未入队，可重新发送"
};

function followupFields(anchor,back,operation) {
  return `<input type="hidden" name="anchor" value="${escape(anchor)}">
    <input type="hidden" name="operation" value="${operation}">${taskBackField(back)}`;
}

export function workFollowupsPage(principal,data,{anchor,back,detailHref,requestId,instruction="",message}) {
  // Rows are newest first within a page; only the latest round overall
  // (seq === latestSeq, on page 1) may be retried. An older rejected round
  // is history once a newer round exists and must not offer retry.
  const latestSeq=data?.latestSeq ?? data?.rows?.[0]?.seq ?? 0;
  const atLimit=latestSeq>=workFollowupLimit;
  const page=data?.page ?? 1,pages=data?.pages ?? 1;
  const paging=data && pages>1 ? `<p class="list-note">追问记录第 ${page} / ${pages} 页（共 ${data.total} 条）。
    ${page>1 ? `<a class="conversation-link" href="${escape(workFollowupHref(anchor,back,page-1))}">查看较新的追问</a>` : ""}
    ${page<pages ? `<a class="conversation-link" href="${escape(workFollowupHref(anchor,back,page+1))}">查看更早的追问</a>` : ""}</p>` : "";
  const canCompose=Boolean(page<=1 && data?.available && !data.newWorkBlocked && !atLimit &&
    (!data.rows.length || ["result","rejected"].includes(data.latestState ?? data.rows[0].state)));
  // A refused submission (e.g. another tab's round still pending) hides the
  // compose form; keep the not-enqueued draft copyable instead of dropping
  // it. Read-only on purpose: never resend it on the user's behalf.
  const rejectedDraft=instruction.trim() && !canCompose ? `<div class="field">
    <label for="followup-rejected-draft">本次未入队的追问草稿（只读，可复制保存；上一轮结束后再自行发送）</label>
    <textarea id="followup-rejected-draft" rows="4" readonly>
${escape(instruction)}</textarea></div>` : "";
  const parts=!data ? `<p class="${data===null?"error":"empty-state"}">${data===null?"暂时无法加载追问。":"当前工单没有可信的原实例报告，不能续接。"}</p>`
    : `${data.available ? "" : '<p class="list-note">原实例当前不可用，不会改投。</p>'}
      ${data.newWorkBlocked==="paused" ? '<p class="list-note">已暂停向该员工发送新追问，可核对已有追问。</p>' :
        data.newWorkBlocked==="runtime-conflict" ? '<p class="list-note">实例标记与其他绑定冲突，不能发送新追问；已有记录仍可核对。</p>' : ""}
      ${atLimit ? `<p class="list-note">原工单追问已达 ${workFollowupLimit} 轮上限，不能再发送新追问；已有记录仍可查看。</p>` : ""}
      ${data.rows.length ? `<ol class="conversation-entries">${data.rows.map(item=>`<li><div class="expansion-record">
        <strong>追问 ${item.seq}</strong><p>${item.state==="rejected" && item.seq!==latestSeq ?
          "原实例明确未接收，未入队；已有更新轮次，仅作历史记录" : followupLabels[item.state]}</p>
        <details class="dispatch-original"><summary>查看本次追问</summary><pre>
${escape(item.instruction)}</pre></details>
        ${item.state==="result" ? `<details class="dispatch-original" open><summary>原员工本轮报告</summary>
          <p>${escape(item.summary)}</p><pre>
${escape(item.draft)}</pre></details>` : ""}
        ${data.available && ["reserved","queued","running"].includes(item.state) ?
          `<form method="post" action="/tasks/followups/action">
            ${followupFields(anchor,back,"refresh")}<input type="hidden" name="seq" value="${item.seq}">
            <button class="mini" type="submit">核对这轮状态</button></form>` : ""}
        ${data.available && !data.newWorkBlocked && item.seq===latestSeq && ["reserved","rejected"].includes(item.state) ? `<form method="post" action="/tasks/followups/action">
          ${followupFields(anchor,back,"retry")}<input type="hidden" name="seq" value="${item.seq}">
          <button class="mini" type="submit">重试同一条追问</button></form>` : ""}
      </div></li>`).join("")}</ol>` : '<p class="empty-state">尚未追问原员工。</p>'}
      ${paging}
      ${canCompose ?
        `<form class="dispatch-compose" method="post" action="/tasks/followups/action">
          ${followupFields(anchor,back,"send")}
          <input type="hidden" name="requestId" value="${escape(requestId)}">
          <div class="field"><label for="followup-text">向原员工追问</label>
          <textarea id="followup-text" name="instruction" rows="4" maxlength="6000" required>
${escape(instruction)}</textarea></div>
          <button class="btn" type="submit">发送追问</button>
        </form>` : ""}`;
  return workspacePage(principal,"/tasks","原工单追问",`<section class="panel">
    ${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}${rejectedDraft}${parts}
    <p><a class="conversation-link" href="${escape(detailHref)}">返回原工单</a></p>
  </section>`);
}

function stopHref(anchor,back) {
  const params=new URLSearchParams({anchor});
  if(back)params.set(back.name,back.value);
  return "/tasks/stop?"+params;
}

const stopStateText={
  idle:"已核对原实例、原工单和当前轮次。确认后才请求撤回。",
  requested:"已提交请求，原实例尚未确认停止。",
  stopped:"原实例已确认：撤回请求已停止原工单。",
  "stopped-not-saved":"原实例已确认停止，但平台尚未保存回执。请刷新核对，不必再次发起撤回。",
  "observed-stopped":"原实例已停止；无法归因于此次网页请求。",
  "already-ended":"原工单已结束，没有执行停止；已记录报告保留。",
  "wrong-round":"原工单已进入其他轮次，未执行停止。",
  "additional-inputs":"同轮还有其他请求，未执行停止。",
  "binding-changed":"原实例绑定已变化，未执行停止。",
  unsupported:"原实例没有启用受约束的撤回，不能从网页发起。",
  missing:"工单不存在或不可访问。",
  "not-observed":"原实例还没有可核对的原工单，不能发起撤回。",
  unavailable:"暂时无法核实撤回状态，不能据此判断已停止。"
};

export function taskStopPage(principal,{anchor,back,state,detailHref}) {
  return workspacePage(principal,"/tasks","原工单撤回",`<section class="panel">
    <p role="status">${stopStateText[state] ?? stopStateText.unavailable}</p>
    ${state==="idle" ? `<form method="post" action="/tasks/stop/request" class="dispatch-compose">
      <input type="hidden" name="anchor" value="${escape(anchor)}">${taskBackField(back)}
      <button class="btn" type="submit">确认撤回原工单</button></form>` : ""}
    ${["requested","unavailable","not-observed","stopped-not-saved"].includes(state) ?
      `<p><a class="conversation-link" href="${escape(stopHref(anchor,back))}">核对撤回状态</a></p>` : ""}
    <p><a class="conversation-link" href="${escape(detailHref)}">返回原工单</a></p>
  </section>`);
}

export function taskArtifactsPage(principal, anchor, data, back, detailHref, {canArchive=false,message=""}={}) {
  const contents=data.state==="missing" ? '<p class="empty-state">交付文件不存在、已失效或不可访问。</p>'
    : data.state!=="ready" ? `${message ? "" : '<p class="error" role="alert">暂时无法核实原实例中的交付文件。</p>'}
      <a class="conversation-link" href="${escape(artifactHref(anchor,back))}">${message ? "返回交付文件" : "重新核实"}</a>`
    : data.files.length ? `<ul class="conversation-entries">${data.files.map(file=>`<li><div class="expansion-record">
      <strong>${escape(file.name)}</strong><p>${file.size} 字节</p>
      <a class="conversation-link" href="${escape(artifactHref(anchor,back,file.id))}" aria-label="下载 ${escape(file.name)}">下载文件</a>
    </div></li>`).join("")}</ul>` : '<p class="empty-state">这份报告没有已核验的下载文件。</p>';
  const state=data.archived ? '<p class="list-note">已保存平台副本，原实例换绑后仍可下载。</p>' :
    canArchive && data.state==="ready" && data.files.length ? `<form method="post" action="/tasks/artifacts/archive">
      <input type="hidden" name="anchor" value="${escape(anchor)}">${taskBackField(back)}
      <button type="submit">保存全部交付文件副本</button><p class="list-note">文件先按原报告核验，再一并保存到本账号。</p>
    </form>` : "";
  return workspacePage(principal,"/tasks","员工交付文件",`<section class="panel">
    ${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}
    ${contents}${state}
    <p><a class="conversation-link" href="${escape(detailHref)}">返回原工单</a></p>
  </section>`);
}

function taskBackField(back) {
  return back ? `<input type="hidden" name="${escape(back.name)}" value="${escape(back.value)}">` : "";
}

function ownerReviewPanel(record, edit, back) {
  if (!record?.report) return "";
  const { anchor, ownerReview: prior } = record;
  const error = edit?.message ? `<p class="error" role="alert">${escape(edit.message)}</p>` : "";
  if (prior) {
    const timestamp = new Date(prior.reviewedAt).toISOString();
    return `<section class="task-evidence"><h3>人工验收</h3>${error}
      <p>${prior.decision === "accepted" ? "已验收" : "已退回，未重新派工"}</p>
      <p><time datetime="${timestamp}">${timestamp.slice(0, 16).replace("T"," ")} UTC</time></p>
      ${prior.reason ? `<div class="dispatch-original"><pre>${escape(prior.reason)}</pre></div>` : ""}
      ${edit?.note ? `<p>本次未记录的理由：</p><div class="dispatch-original"><pre>${escape(edit.note)}</pre></div>` : ""}
    </section>`;
  }
  return `<section class="task-evidence"><h3>人工验收</h3>${error}
    <form class="dispatch-compose" method="post" action="/tasks/review">
      <input type="hidden" name="anchor" value="${escape(anchor)}">
      ${taskBackField(back)}
      <div class="field"><label for="task-review-decision">处理结果</label>
      <select id="task-review-decision" name="decision" required>
        <option value="">请选择</option>
        <option value="accepted"${edit?.decision === "accepted" ? " selected" : ""}>验收通过</option>
        <option value="returned"${edit?.decision === "returned" ? " selected" : ""}>退回</option>
      </select></div>
      <div class="field"><label for="task-review-note">理由（退回必填）</label>
      <textarea id="task-review-note" name="note" rows="4" maxlength="${taskReviewNoteLimit}">
${escape(edit?.note ?? "")}</textarea></div>
      <p class="list-note">提交后保留本次判定；退回不会自动重新派工。</p>
      <button class="btn" type="submit">保存验收结果</button>
    </form>
  </section>`;
}

export function taskEvidencePage(principal, record, failed, notice = "", reviewEdit = null, back = null, canCheckStop=false) {
  const contents = failed ? '<p class="error" role="alert">暂时无法读取派工详情，请稍后刷新。</p>'
    : record === null ? '<p class="empty-state">派工记录不存在或不可访问。</p>'
    : `${dispatchDetails(record)}
      ${record.report ? `<details class="dispatch-original" open><summary>员工报告</summary>
        ${record.report.summary ? `<p>${escape(record.report.summary)}</p>` : ""}
        ${record.report.draft ? `<pre>\n${escape(record.report.draft)}</pre>` : ""}
      </details>
      ${declaredArtifacts(record.report).length ? `<p><a class="conversation-link" href="${escape(artifactHref(record.anchor,back))}">查看交付文件</a></p>` : ""}
      <p><a class="conversation-link" href="${escape(workFollowupHref(record.anchor,back))}">追问原员工</a></p>` : `<p class="list-note">平台未记录结果，不能据此判断任务已完成。</p>
        ${record.terminalState==="stopped" ? '<p class="list-note">原实例已确认停止。此状态不是平台发出的撤回回执。</p>' : ""}
        ${notice ? `<p role="status">${escape(notice)}</p>` : ""}
        ${record.accepted ? `<form method="post" action="/tasks/refresh-report">
          <input type="hidden" name="anchor" value="${escape(record.anchor)}">
          ${taskBackField(back)}
          <button class="btn" type="submit">查询员工报告</button>
        </form>` : ""}`}`;
  return workspacePage(principal, "/tasks", "任务详情", `<section class="panel">
    ${contents}${ownerReviewPanel(record, reviewEdit, back)}
    ${canCheckStop && record?.accepted ? `<p><a class="conversation-link" href="${escape(stopHref(record.anchor,back))}">核对或撤回原工单</a></p>` : ""}
    ${back ? `<p><a class="conversation-link" href="${escape(back.href)}">${escape(back.label)}</a></p>` : ""}
    <a class="conversation-link" href="/tasks">返回任务看板</a>
  </section>`);
}

function retryDispatchForm(anchor, back) {
  return `<form method="post" action="/conversations/retry">
    <input type="hidden" name="anchor" value="${escape(anchor)}">${taskBackField(back)}
    <button class="btn" type="submit">重试同次派工</button>
  </form>`;
}

// Exact resubmission of the original dispatch when no anchor is known yet:
// the initial write may have failed before any record existed, or acceptance
// recording may have failed after the bridge received the order. Reusing the
// same requestId lets the store dedupe or conflict-check instead of opening
// a second order. The instruction rides in a hidden textarea, not a hidden
// input, so browser newline normalization round-trips multiline text the
// same way the original textarea submission did.
function retryOriginalDispatchForm({ memberId, requestId, instruction, attachment }) {
  return `<form method="post" action="/conversations">
    <input type="hidden" name="memberId" value="${escape(memberId)}">
    <input type="hidden" name="requestId" value="${escape(requestId)}">
    <textarea name="instruction" hidden>\n${escape(instruction)}</textarea>
    ${attachment ? `<input type="hidden" name="attachmentName" value="${escape(attachment.name)}">
    <input type="hidden" name="attachmentContent" value="${escape(attachment.content)}">` : ""}
    <button class="btn" type="submit">重试同次派工</button>
  </form>`;
}

function dispatchComposer({ employees, requestId, memberId, instruction = "", error, retryAnchor, retryInput, locked, attachmentName }) {
  if (!employees.length && !error) return '<p class="empty-state">当前没有经宿主批准的派工员工。</p>';
  const notice = error ? `<p class="error" role="alert">${escape(error)}</p>` : "";
  if (locked) return `<section class="dispatch-compose">
    <h2>派工</h2>
    ${notice}
    ${instruction ? `<div class="field"><label for="dispatch-text">派工文本</label>
      <textarea id="dispatch-text" rows="4" readonly>\n${escape(instruction)}</textarea></div>` : ""}
    ${attachmentName ? `<p>原附件：${escape(attachmentName)}</p>` : ""}
    ${retryAnchor ? retryDispatchForm(retryAnchor)
      : retryInput ? retryOriginalDispatchForm(retryInput)
      : '<a class="conversation-link" href="/conversations">返回会话</a>'}
  </section>`;

  return `
  <form class="dispatch-compose" method="post" action="/conversations">
    <h2>派工</h2>
    ${notice}
    <input type="hidden" name="requestId" value="${escape(requestId)}">
    <div class="field"><label for="dispatch-member">负责员工</label>
      <select id="dispatch-member" name="memberId" required>
        <option value="">请选择员工</option>
        ${employees.map(employee => `<option value="${employee.memberId}"${employee.memberId === memberId ? " selected" : ""}>${escape(employee.name)}</option>`).join("")}
      </select></div>
    <div class="field"><label for="dispatch-text">派工文本</label>
      <textarea id="dispatch-text" name="instruction" rows="4" maxlength="6000" required>\n${escape(instruction)}</textarea></div>
    ${employees.length ? `<div class="dispatch-attachment" hidden>
      <button class="btn" type="button" data-pick-file>＋ 添加附件</button>
      <input type="file" accept=".txt,text/plain" aria-label="选择 .txt 附件" hidden>
      <button class="btn" type="button" data-remove-file hidden>移除附件</button>
      <p data-file-status role="status">支持一个 .txt 文件，最多 4 KiB。</p>
    </div>
    <button class="btn" type="submit">提交派工</button>
    <script src="/conversation-attachment.js" defer></script>` : ""}
  </form>`;
}

function dispatchDetails(record, live = false) {
  const { title, assignee, attachmentName } = record;
  return `<h2>${escape(title)}</h2>
    <dl>
      <div><dt>负责员工</dt><dd>${escape(assignee)}</dd></div>
      <div><dt>派工状态</dt><dd>${statusLabel(record, "receipt", live)}</dd></div>
      ${attachmentName ? `<div><dt>附件</dt><dd>${escape(attachmentName)}</dd></div>` : ""}
      <div><dt>逐轮报告</dt><dd>${statusLabel(record, "report", live)}</dd></div>
    </dl>`;
}

export function pendingDispatchPage(principal, record, back, error = "") {
  const detail = record ? `${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
  ${dispatchDetails(record)}
  <details class="dispatch-original">
    <summary>查看派工原文</summary>
    <pre>\n${escape(record.instruction)}</pre>
  </details>
  ${record.dispatchPaused ? '<p class="list-note">员工已暂停接收新工单；恢复后可重试原派工。</p>' : retryDispatchForm(record.anchor,back)}` : '<p class="empty-state">派工记录不存在或不可访问。</p>';
  return workspacePage(principal, back && back.name !== "history" ? "/tasks" : "/conversations", back ? "待确认派工" : "会话", `
<section class="panel">${detail}
  <a class="conversation-link" href="${escape(back?.href ?? "/conversations")}">${escape(back?.label ?? "返回派工动态")}</a>
</section>`);
}

function conversationHistory(records, composer) {
  if (records === null) return composer + '<p class="error" role="alert">暂时无法加载会话，请稍后刷新。</p>';
  const entries = records.map(record => {
    const { anchor, title, assignee, accepted } = record;
    const href = accepted ? "#" + anchor : "/conversations/detail?anchor=" + anchor;
    return `<li><a href="${href}"><strong>${escape(title)}</strong><span>${escape(assignee)} · ${statusLabel(record)}</span></a></li>`;
  }).join("");
  const details = records.filter(record => record.accepted).map(record => `
  <section class="conversation-detail" id="${record.anchor}" tabindex="-1">
    ${dispatchDetails(record, true)}
    <a class="conversation-link" href="/tasks/detail?anchor=${record.anchor}">前往任务看板查看报告</a>
    <a class="conversation-link" href="#conversation-list">返回派工动态</a>
  </section>`).join("");
  return `
  <div class="conversation-list" id="conversation-list" tabindex="-1">
    ${composer}
    <div class="panel-header"><h2>派工动态</h2><a class="conversation-link" href="/tasks">查看派工草稿</a></div>
    <p class="list-note"><a class="conversation-link" href="/conversations/history">搜索与归档会话</a></p>
    ${entries ? `<ul class="conversation-entries">${entries}</ul>` : '<p class="empty-state">暂无派工记录。</p>'}
  </div>
  ${details}
  <p class="list-note conversation-note">实例接收回执仅表示派工已入队。</p>
  ${records.length ? pollStatusMarkup : ""}`;
}

export function conversationHistoryPage(principal, data, filters, message = "") {
  const rest = data ? `<form class="dispatch-compose" method="get" action="/conversations/history">
    <div class="field"><label for="history-kind">显示</label><select id="history-kind" name="state">
      <option value="current"${filters.state === "current" ? " selected" : ""}>正常会话</option>
      <option value="archived"${filters.state === "archived" ? " selected" : ""}>已归档</option></select></div>
    <div class="field"><label for="history-employee">员工</label><select id="history-employee" name="employee">
      <option value="">全部员工</option>
      ${data.roster.map(row => `<option value="${row.id}"${filters.member === row.id ? " selected" : ""}>${escape(row.name)}</option>`).join("")}
    </select></div>
    <div class="field"><label for="history-query">标题</label><input id="history-query" name="q" maxlength="120" value="${escape(filters.q)}"></div>
    <div class="field"><label for="history-from">起始日期（UTC）</label><input id="history-from" type="date" name="from" value="${escape(filters.from)}"></div>
    <div class="field"><label for="history-through">截止日期（UTC）</label><input id="history-through" type="date" name="through" value="${escape(filters.through)}"></div>
    <button class="btn" type="submit">应用筛选</button>
  </form>
  <p class="list-note">只归档验收通过的会话。日期筛选不包含没有历史时间的旧记录。</p>
  ${data.rows.length ? `<ul class="conversation-entries">${data.rows.map(row => {
    const action = row.archivedAt != null ? "restore" : row.decision === "accepted" ? "archive" : null;
    const terminal = terminalObservationLabels.get(row.terminalState);
    const path = !row.accepted && !row.hasReport ? "/conversations/detail" : "/tasks/detail";
    return `<li><div class="expansion-record">
      <a href="${path}?${escape(new URLSearchParams({anchor:row.anchor,history:historyQuery(filters)}).toString())}"><strong>${escape(row.title)}</strong></a>
      <p>${escape(row.employee)} · ${row.hasReport ? "已记录报告" : row.accepted ? "已接收" : "接收未确认"}${terminal ? ` · ${terminal}` : ""} ·
        ${row.createdAt == null ? "历史时间缺失" : new Date(row.createdAt).toISOString().slice(0,10)}</p>
      ${action ? `<form method="post" action="/conversations/history/archive">
        ${Object.entries({anchor:row.anchor,action,state:filters.state,employee:filters.member ?? "",q:filters.q,from:filters.from,through:filters.through,cursor:filters.cursor})
          .map(([key,value])=>`<input type="hidden" name="${key}" value="${escape(value)}">`).join("")}
        <button class="mini" type="submit" aria-label="${action === "archive" ? "归档" : "恢复"} ${escape(row.title)}">${action === "archive" ? "归档" : "恢复"}</button>
      </form>` : ""}
      </div></li>`;
  }).join("")}</ul>` : '<p class="empty-state">没有匹配的会话。</p>'}
  ${filters.cursor || data.nextCursor ? `<nav aria-label="会话历史分页">
    ${filters.cursor ? `<a class="conversation-link" href="${escape(historyHref({ ...filters, cursor: "" }))}">返回第一页</a>` : ""}
    ${data.nextCursor ? `<a class="conversation-link" href="${escape(historyHref({ ...filters, cursor: data.nextCursor }))}">查看更早记录</a>` : ""}
  </nav>` : ""}`
    : `<a class="conversation-link" href="${escape(filters ? historyHref(filters) : "/conversations/history")}">重新打开会话历史</a>`;
  return workspacePage(principal, "/conversations", "搜索与归档会话", `<section class="panel">
    ${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}${rest}
    <p><a class="conversation-link" href="/conversations">返回会话</a></p></section>`);
}

export function conversationsPage(principal, records, form) {
  return workspacePage(principal, "/conversations", "会话",
    `<section class="panel conversation-panel">${conversationHistory(records, dispatchComposer(form))}</section>`);
}
