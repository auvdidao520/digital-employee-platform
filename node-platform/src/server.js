import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  createToken, sessionCookie, sessionCookieName, sessionDigest, sessionSeconds, tokenDigest, validCredentials, verifyPassword
} from "./auth.js";
import { loginPage, spacePage, teamPage, tasksPage, conversationsPage } from "./views.js";

const browserAssets = [
  ["style.css", "text/css; charset=utf-8"],
  ["theme-dark.css", "text/css; charset=utf-8"],
  ["theme.js", "text/javascript; charset=utf-8"],
  ["tasks-filter.js", "text/javascript; charset=utf-8"]
].map(([name, mime]) => {
  const contents = readFileSync(new URL(name, import.meta.url));
  return ["/" + name, { GET: ({ response }) => send(response, 200, mime, contents) }];
});
class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, type, body) {
  response.writeHead(status, { "Content-Type": type });
  response.end(body);
}

function html(response, status, body) {
  send(response, status, "text/html; charset=utf-8", body);
}

function json(response, status, data) {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(data));
}

function redirect(response, target) {
  response.writeHead(303, { Location: target });
  response.end();
}

async function credentials(request) {
  const type = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") throw new RequestError(415, "需要使用登录表单");
  const limit = 4096;
  if (Number(request.headers["content-length"]) > limit) throw new RequestError(413, "请求内容过大");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, "请求内容过大");
    chunks.push(chunk);
  }
  let params;
  try {
    const data = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    decodeURIComponent(data);
    params = new URLSearchParams(data);
  } catch {
    return null;
  }
  const username = params.get("username");
  const password = params.get("password");
  if (params.size !== 2 || username === null || password === null) return null;
  return validCredentials(username, password) ? { username, password } : null;
}

export function createPlatformServer(store) {
  let loginWindowEnd = 0;
  let loginAttempts = 0;
  let activeLogins = 0;

  async function login(request, response, previousDigest, cookieName) {
    const form = await credentials(request);
    if (!form) return html(response, 400, loginPage("账号或密码格式不正确"));

    const now = Date.now();
    if (now >= loginWindowEnd) {
      loginWindowEnd = now + 60_000;
      loginAttempts = 0;
    }
    if (loginAttempts >= 30 || activeLogins >= 4) {
      response.setHeader("Retry-After", loginAttempts >= 30 ? Math.ceil((loginWindowEnd - now) / 1000) : 1);
      return html(response, 429, loginPage("登录请求较多，请稍后重试"));
    }

    loginAttempts += 1;
    activeLogins += 1;
    try {
      const account = store.accountCredentials(form.username);
      if (!await verifyPassword(form.password, account)) {
        return html(response, 401, loginPage("账号或密码不正确"));
      }
      const token = createToken();
      const issued = Date.now();
      store.replaceSession(previousDigest, tokenDigest(token), account.id, issued, issued + sessionSeconds * 1000);
      response.setHeader("Set-Cookie", sessionCookie(cookieName, token));
      redirect(response, "/space");
    } finally {
      activeLogins -= 1;
    }
  }

  // URL 与 HTTP 方法只在路由表注册一次；Allow 也从同一处生成。
  function requireSession(handler, api = false) {
    return context => {
      const { response, principal } = context;
      if (!principal) {
        return api ? json(response, 401, { error: "请先登录" }) : redirect(response, "/login");
      }
      return handler({ response, principal });
    };
  }

  function workspaceCollection(page, load) {
    return requireSession(({ response, principal }) => {
      let records;
      try {
        records = load(principal.spaceId);
      } catch (error) {
        console.error(error);
        return html(response, 500, page(principal, null));
      }
      return html(response, 200, page(principal, records));
    });
  }

  function currentSpace({ spaceId, displayName }) {
    return { id: spaceId, name: displayName + "的个人空间" };
  }

  const routes = new Map([
    ["/", { GET: ({ response, principal }) => redirect(response, principal ? "/space" : "/login") }],
    ["/login", {
      GET: ({ response, principal }) => principal ? redirect(response, "/space") : html(response, 200, loginPage()),
      POST: ({ request, response, digest, cookieName }) => login(request, response, digest, cookieName)
    }],
    ["/logout", { POST: ({ response, digest, cookieName }) => {
      if (digest) store.revokeSession(digest);
      response.setHeader("Set-Cookie", sessionCookie(cookieName));
      return redirect(response, "/login");
    } }],
    ...browserAssets,
    ["/space", { GET: requireSession(({ response, principal }) =>
      html(response, 200, spacePage(principal, currentSpace(principal)))) }],
    ["/team", { GET: requireSession(({ response, principal }) =>
      html(response, 200, teamPage(principal, store.membersForSpace(principal.spaceId)))) }],
    ["/tasks", { GET: workspaceCollection(tasksPage, store.dispatchDraftsForSpace) }],
    ["/conversations", { GET: workspaceCollection(conversationsPage, store.conversationsForSpace) }],
    ["/api/session", { GET: requireSession(({ response, principal: { accountId, username, displayName } }) =>
      json(response, 200, { accountId, username, displayName }), true) }],
    ["/api/space", { GET: requireSession(({ response, principal }) =>
      json(response, 200, currentSpace(principal)), true) }]
  ]);

  const server = createServer({
    headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000
  }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    response.setHeader("X-Content-Type-Options", "nosniff");
    // 让浏览器的同源表单保留 Origin，供下方的来源校验使用。
    response.setHeader("Referrer-Policy", "same-origin");

    try {
      const { port } = server.address();
      const authority = request.headers.host;
      const suffix = port === 80 ? "" : ":" + port;
      if (request.headersDistinct.host?.length !== 1 ||
          (authority !== "127.0.0.1" + suffix && authority !== "localhost" + suffix)) {
        throw new RequestError(400, "无效的服务地址");
      }
      const origin = "http://" + authority;
      const url = URL.parse(request.url, origin);
      if (!url || url.origin !== origin || !request.url.startsWith("/") || url.search) {
        throw new RequestError(400, "无效的请求地址或查询参数");
      }

      const methods = routes.get(url.pathname);
      if (!methods) throw new RequestError(404, "页面不存在");
      if (!Object.hasOwn(methods, request.method)) {
        response.setHeader("Allow", Object.keys(methods).join(", "));
        throw new RequestError(405, "请求方法不支持");
      }
      if (request.method === "POST" && request.headers.origin !== origin) {
        throw new RequestError(403, "请求来源不受信任");
      }

      // Cookie 不按端口隔离；同一电脑上的独立实例使用不同名称。
      const cookieName = sessionCookieName(port);
      const digest = sessionDigest(cookieName, request.headers.cookie);
      return await methods[request.method]({
        request, response, digest, cookieName,
        get principal() { return digest ? store.principalForSession(digest, Date.now()) : undefined; }
      });
    } catch (error) {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof RequestError) {
        if (error.status === 413) response.setHeader("Connection", "close");
        return send(response, error.status, "text/plain; charset=utf-8", error.message);
      }
      console.error(error);
      send(response, 500, "text/plain; charset=utf-8", "服务暂不可用");
    }
  });
  return server;
}
