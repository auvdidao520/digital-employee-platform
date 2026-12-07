const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = text => String(text).replace(/[&<>"']/g, char => entities[char]);

function document(title, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · 数字员工平台</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>${body}</body>
</html>`;
}

export function loginPage(error = "") {
  return document("登录", `
<main class="card login">
  <p class="brand">数字员工平台</p>
  <h1>登录</h1>
  ${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
  <form method="post" action="/login">
    <label for="username">账号</label>
    <input id="username" name="username" autocomplete="username" autocapitalize="none" required maxlength="32">
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128">
    <button type="submit">登录</button>
  </form>
</main>`);
}

const navigation = [["/space", "个人空间"], ["/team", "我的团队"], ["/tasks", "任务看板"]];

function workspacePage(active, heading, content) {
  return document(heading, `
<header class="bar">
  <span class="brand">数字员工平台</span>
  <form method="post" action="/logout"><button type="submit" class="secondary">退出登录</button></form>
</header>
<div class="workspace">
  <nav class="workspace-nav" aria-label="工作台">
    ${navigation.map(([href, label]) => `<a href="${href}"${href === active ? ' aria-current="page"' : ""}>${label}</a>`).join("")}
  </nav>
  <main class="card space">
    <h1>${escape(heading)}</h1>
    ${content}
  </main>
</div>`);
}

export function spacePage({ username, displayName }, space) {
  return workspacePage("/space", space.name, `
<dl>
  <div><dt>姓名</dt><dd>${escape(displayName)}</dd></div>
  <div><dt>账号</dt><dd>${escape(username)}</dd></div>
</dl>`);
}

function workspaceList(rows, { label, detail, status }) {
  return `<ul class="workspace-list">${rows.map(row => `
  <li><div><strong>${escape(label(row))}</strong><small>${escape(detail(row))}</small></div>
    <span class="status-chip">${escape(status)}</span></li>`).join("")}</ul>`;
}

export function teamPage(members) {
  const contents = members.length ? workspaceList(members, {
    label: member => member.name,
    detail: member => member.role === "leader" ? "数字领导" : "数字员工",
    status: "待验证"
  }) : '<p class="empty-state">你的团队还没有成员。实例登记后会在这里显示。</p>';
  return workspacePage("/team", "我的团队", contents);
}

export function tasksPage(drafts) {
  if (drafts === null) {
    return workspacePage("/tasks", "任务看板", '<p class="error" role="alert">暂时无法加载任务看板，请稍后刷新。</p>');
  }
  const contents = drafts.length ? `<p class="list-note">最多显示最近 50 条派工草稿，均未发送。</p>
${workspaceList(drafts, {
  label: draft => draft.title,
  detail: draft => "指派给 " + draft.assignee,
  status: "未发送"
})}` : '<p class="empty-state">目前没有派工草稿。</p>';
  return workspacePage("/tasks", "任务看板", contents);
}
