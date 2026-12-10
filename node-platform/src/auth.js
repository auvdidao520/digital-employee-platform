import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const cost = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 };
export const sessionCookieName = port => "dep_node_session_" + port;
export const sessionSeconds = 8 * 60 * 60;

export const validUsername = username => typeof username === "string" && /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username);

export function validCredentials(username, password) {
  const bytes = Buffer.byteLength(password);
  return validUsername(username)
    && bytes >= 12 && bytes <= 128 && !/\p{Cc}/u.test(password);
}

export async function passwordRecord(password) {
  const salt = randomBytes(16);
  return { salt, hash: await derive(password, salt, 32, cost) };
}

export async function verifyPassword(password, account) {
  const hash = await derive(password, account?.salt ?? Buffer.alloc(16), 32, cost);
  const matches = timingSafeEqual(hash, account?.hash ?? Buffer.alloc(32));
  return matches && Boolean(account);
}

export function createToken() {
  return randomBytes(32).toString("base64url");
}

export function tokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

export function sessionDigest(cookieName, cookie = "") {
  const tokens = cookie.split(";").map(part => part.trim())
    .filter(part => part.startsWith(cookieName + "="));
  const value = tokens[0]?.slice(cookieName.length + 1);
  return tokens.length === 1 && /^[A-Za-z0-9_-]{43}$/.test(value)
    ? tokenDigest(value) : null;
}

export function sessionCookie(cookieName, token = "") {
  const expires = token ? sessionSeconds : 0;
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${expires}`;
}
