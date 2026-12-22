/**
 * 自托管云同步账号与会话（MySQL zhiwei）
 *
 * 完全同源：注册/登录/同步都打本站 /api/cloud/*，不再经过第三方云 SDK，
 * 因此自定义域名、局域网 IP、127.0.0.1 都能登录，没有 Origin 白名单限制。
 *
 * 安全：scrypt 加盐摘要存密码；cookie 只带随机令牌，数据库只存 SHA-256 摘要；
 * 会话 30 天有效，退出即删行；所有查询参数化。
 */
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { query, exec, sqlNow, isoTime } from './mysql';

export const CLOUD_COOKIE = 'zw_cloud_session';
const SESSION_DAYS = 30;

export interface CloudAccount {
  id: string;
  email: string;
  name: string | null;
  /** 账号注册时间；currentCloudSession 会带出，供会员中心显示 */
  createdAt?: string | null;
}

interface CloudAccountRow extends CloudAccount {
  salt: string;
  hash: string;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function passwordHash(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function constantEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 191;
}

export async function findCloudUserByEmail(email: string): Promise<CloudAccountRow | null> {
  const rows = await query(
    `SELECT id, email, name, salt, password_hash AS hash FROM zw_cloud_users WHERE email_lc = ?`,
    [normalizeEmail(email)],
  );
  return rows[0] ? (rows[0] as unknown as CloudAccountRow) : null;
}

export async function createCloudUser(
  email: string, password: string, name?: string,
): Promise<CloudAccount> {
  const e = String(email).trim();
  const lc = normalizeEmail(e);
  const salt = crypto.randomBytes(16).toString('hex');
  const id = crypto.randomUUID();
  await exec(
    `INSERT INTO zw_cloud_users
     (id, email, email_lc, name, salt, password_hash, created_at, last_login_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [id, e.slice(0, 191), lc, (name || e.split('@')[0]).slice(0, 64),
      salt, passwordHash(password, salt), sqlNow(), sqlNow()],
  );
  return { id, email: e, name: (name || e.split('@')[0]).slice(0, 64) };
}

/** 账号不存在时也做一次等价的 scrypt 运算，避免用响应时间枚举已注册邮箱 */
const DUMMY_SALT = '6f1c2a9d3b8e4705a1d2c3b4e5f60718';
const DUMMY_HASH = passwordHash('not-a-real-account-password', DUMMY_SALT);

export async function checkCloudPassword(
  email: string, password: string,
): Promise<CloudAccount | null> {
  const row = await findCloudUserByEmail(email);
  const computed = passwordHash(password, row?.salt || DUMMY_SALT);
  const matched = constantEqual(computed, row?.hash || DUMMY_HASH);
  if (!row || !matched) return null;
  await exec('UPDATE zw_cloud_users SET last_login_at = ? WHERE id = ?', [sqlNow(), row.id]);
  return { id: row.id, email: row.email, name: row.name };
}

/** 重置密码：换新盐重新哈希，并让该账号的所有旧会话立即失效 */
export async function updateCloudPassword(email: string, password: string): Promise<boolean> {
  const row = await findCloudUserByEmail(email);
  if (!row) return false;
  const salt = crypto.randomBytes(16).toString('hex');
  await exec(
    'UPDATE zw_cloud_users SET salt = ?, password_hash = ? WHERE id = ?',
    [salt, passwordHash(password, salt), row.id],
  );
  await exec('DELETE FROM zw_cloud_sessions WHERE user_id = ?', [row.id]);
  return true;
}

/** 签发新会话，返回写入 cookie 的明文令牌（数据库只存摘要） */
export async function issueSession(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await exec('DELETE FROM zw_cloud_sessions WHERE expires_at < UTC_TIMESTAMP(3)');
  await exec(
    `INSERT INTO zw_cloud_sessions (token_hash, user_id, expires_at, created_at)
     VALUES (?,?,?,?)`,
    [hashToken(token), userId,
      new Date(now + SESSION_DAYS * 86400_000).toISOString().replace('T', ' ').slice(0, 23),
      sqlNow()],
  );
  return token;
}

/** 从请求 cookie 解析当前云账号；过期/伪造/已退出一律返回 null */
export async function currentCloudSession(): Promise<CloudAccount | null> {
  const jar = await cookies();
  const token = jar.get(CLOUD_COOKIE)?.value;
  if (!token) return null;
  const rows = await query(
    `SELECT u.id, u.email, u.name, u.created_at FROM zw_cloud_sessions s
     JOIN zw_cloud_users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP(3)`,
    [hashToken(token)],
  );
  return rows[0] ? {
    id: String(rows[0].id), email: String(rows[0].email),
    name: rows[0].name ? String(rows[0].name) : null,
    createdAt: isoTime(rows[0].created_at),
  } : null;
}

export async function currentCloudUserId(): Promise<string | null> {
  return (await currentCloudSession())?.id ?? null;
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(CLOUD_COOKIE)?.value;
  if (token) await exec('DELETE FROM zw_cloud_sessions WHERE token_hash = ?', [hashToken(token)]);
}

export function setCloudCookie(res: NextResponse, token: string): void {
  res.cookies.set(CLOUD_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 86400,
  });
}

export function clearCloudCookie(res: NextResponse): void {
  res.cookies.set(CLOUD_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
}
