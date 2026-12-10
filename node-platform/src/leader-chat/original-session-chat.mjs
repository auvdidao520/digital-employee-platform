import { timingSafeEqual } from 'node:crypto';
import { requestLoopbackJson } from '../loopback-json.js';
import { createOriginalAppSessionVerifier, legacyCookie } from '../original-app-session.mjs';
import { createOriginalChatHandler, ClientError, LEADER_CHAT_PATH } from './original-chat-api.mjs';
import { createOriginalUploadHandler } from '../original-upload.mjs';

const JAVA_HISTORY = LEADER_CHAT_PATH;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;

export function createOriginalSessionChatHandler({ session, tomcatRelay = false, uploadStore, ...chat }) {
  const verifySession = createOriginalAppSessionVerifier(session);
  const { javaPort, contextPath = '', token } = session;
  const target = tomcatRelay ? '/api/internal/original-app/leader-history' : JAVA_HISTORY;
  const proof = Buffer.from('Bearer ' + token);
  async function legacyHistory(_owner, cookieHeader) {
    const cookie = legacyCookie(cookieHeader);
    if (!cookie) throw new ClientError(401, '登录已过期，请刷新页面重新登录');
    // This endpoint checks Java's existing leader entitlement. Do not forward
    // other browser cookies, redirects, or user-chosen URLs.
    const response = await requestLoopbackJson(javaPort, contextPath + target,
      { Accept: 'application/json', Cookie: cookie, ...(tomcatRelay ? {Authorization:'Bearer ' + token} : {}) },
      { timeoutMs: 3000, maxBytes: MAX_HISTORY_BYTES });
    if ([302, 303, 401].includes(response.status)) {
      throw new ClientError(401, '登录已过期，请刷新页面重新登录');
    }
    if (response.status === 403) throw new ClientError(403, '当前账号没有对话权限');
    if (response.status !== 200 || response.value?.code !== 0 || !Array.isArray(response.value?.data)) {
      throw new Error('Legacy leader access or history could not be verified');
    }
    return response.value.data;
  }
  const handler = createOriginalChatHandler({ ...chat, verifySession, legacyHistory, attachments:tomcatRelay?uploadStore:undefined });
  const attachments = tomcatRelay && uploadStore && createOriginalUploadHandler({
    store:uploadStore, verifySession, uploadOrigin:chat.expectedOrigin,
  });
  if (!tomcatRelay) return handler;
  return (req, res) => {
    const headers = req.headersDistinct?.authorization ?? [];
    const supplied = Buffer.from(headers.length === 1 ? headers[0] : '');
    if (req.socket.remoteAddress !== '127.0.0.1' || supplied.length !== proof.length ||
        !timingSafeEqual(proof, supplied)) {
      res.writeHead(404, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      res.end(JSON.stringify({code:404,msg:'Not found',data:null}));
      req.resume();
      return;
    }
    const origin = req.headersDistinct?.['x-dep-original-origin'] ?? [];
    req.headers.origin = origin.length === 1 ? origin[0] : undefined;
    if (attachments && (req.url === '/api/attachments' || /^\/api\/attachments\/[\da-f-]+$/.test(req.url))) {
      return attachments(req,res);
    }
    return handler(req, res);
  };
}
