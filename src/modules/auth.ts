import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Sqlite } from "../db/database";
import { BusinessError } from "../domain/money";
import { audit } from "./commands";

export const sessionCookie = "micro_erp_session";
export const sessionSeconds = 60 * 60 * 24 * 7;
const loginLimit = 8;
const loginWindow = 15 * 60;
const fallback = "00000000000000000000000000000000:" + "00".repeat(64);

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

function checkHash(password: string, stored: string) {
  const [salt, key] = stored.split(":");
  const expected = Buffer.from(key, "hex");
  const observed = scryptSync(password, Buffer.from(salt, "hex"), 64);
  return expected.length === observed.length && timingSafeEqual(expected, observed);
}

export function setPassword(sql: Sqlite, password: string, reset = false) {
  if (password.length < 12 || password.length > 256) throw new BusinessError("密码须为 12–256 个字符");
  const salt = randomBytes(16);
  const hash = `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
  sql.transaction(() => {
    const hasAccount = Boolean(sql.prepare("SELECT 1 FROM users WHERE id=1").get());
    if (hasAccount && !reset) throw new BusinessError("管理员已存在，请使用 --reset 重置");
    sql.prepare("INSERT INTO users VALUES (1,?) ON CONFLICT(id) DO UPDATE SET password_hash=excluded.password_hash").run(hash);
    sql.exec("DELETE FROM sessions; DELETE FROM login_attempts;");
    audit(sql, hasAccount ? "admin_reset" : "admin_init", "administrator", "本机管理员命令");
  }).immediate();
}

export function verifyPassword(sql: Sqlite, password: string) {
  if (password.length > 256) return false;
  const row = sql.prepare<[], { password_hash: string }>("SELECT password_hash FROM users WHERE id=1").get();
  return checkHash(password, row?.password_hash || fallback) && Boolean(row);
}

export function login(sql: Sqlite, password: string, now = Math.floor(Date.now() / 1000)) {
  if (password.length > 256) throw new BusinessError("密码错误或管理员尚未初始化");
  const token = sql.transaction(() => {
    sql.prepare("DELETE FROM login_attempts WHERE tried_at<=?").run(now - loginWindow);
    const counter = sql.prepare<[], { count: bigint }>("SELECT COUNT(*) AS count FROM login_attempts").get()!;
    if (counter.count >= loginLimit) return undefined;
    if (!verifyPassword(sql, password)) {
      sql.prepare("INSERT INTO login_attempts (tried_at) VALUES (?)").run(now);
      return null;
    }
    const token = randomBytes(32).toString("base64url");
    sql.prepare("DELETE FROM sessions WHERE expires_at<=?").run(now);
    sql.exec("DELETE FROM login_attempts");
    sql.prepare("INSERT INTO sessions VALUES (?,1,?)").run(tokenHash(token), now + sessionSeconds);
    audit(sql, "login", "administrator", "登录成功");
    return token;
  }).immediate();
  if (token === undefined) throw new BusinessError("登录尝试过多，请稍后再试");
  if (token === null) throw new BusinessError("密码错误或管理员尚未初始化");
  return token;
}

export function validSession(sql: Sqlite, token: string | undefined, now = Math.floor(Date.now() / 1000)) {
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return false;
  return Boolean(sql.prepare("SELECT 1 FROM sessions WHERE token_hash=? AND expires_at>?").get(tokenHash(token), now));
}

export function logout(sql: Sqlite, token: string) {
  sql.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash(token));
}
