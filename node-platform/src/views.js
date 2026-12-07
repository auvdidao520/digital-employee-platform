const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = text => String(text).replace(/[&<>"']/g, char => entities[char]);

function document(title, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · 数字员工平台</title>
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

export function spacePage({ username, displayName }, space) {
  return document("个人空间", `
<header class="bar">
  <span class="brand">数字员工平台</span>
  <form method="post" action="/logout"><button type="submit" class="secondary">退出登录</button></form>
</header>
<main class="card space">
  <p class="section-label">个人空间</p>
  <h1>${escape(space.name)}</h1>
  <dl>
    <div><dt>姓名</dt><dd>${escape(displayName)}</dd></div>
    <div><dt>账号</dt><dd>${escape(username)}</dd></div>
  </dl>
</main>`);
}
