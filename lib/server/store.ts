/**
 * 服务端存储与会话 —— MySQL（zhiwei 库）
 *
 * 账户、命盘历史、模拟订单全部落在数据库表 zw_users / zw_history / zw_orders，
 * 不再依赖 data/*.json；旧数据卷里的 JSON 会在首次启动时自动导入（见 mysql.ts）。
 * 密码用 scrypt 加盐，会话用随机令牌的 httpOnly cookie，库里只存 SHA-256 摘要，
 * 不存明文口令；数据库异常时一律按「未登录」处理，不再回退到不可撤销的旧版 HMAC cookie。
 *
 * 注意：所有读写函数均为 async（数据库 I/O），调用方必须 await。
 */
import crypto from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import type { BirthInfo } from '@/lib/ziwei/types';
import { findPlan, expireAtFor, type PlanKey } from './plans';
import { query, exec, sqlTime, sqlNow, isoTime } from './mysql';

export interface UserRow {
  id: string;
  username: string;
  salt: string;
  hash: string;
  member: boolean;
  /** 当前生效的套餐；member=false 时无意义 */
  plan?: PlanKey;
  /** ISO 到期时间；null 表示永久；未开通时为 undefined */
  memberExpireAt?: string | null;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  username: string;
  /** 会员权益当前是否有效（含到期判断） */
  member: boolean;
  memberActive: boolean;
  plan?: PlanKey;
  memberExpireAt?: string | null;
  createdAt: string;
}

export interface OrderRow {
  id: string;
  uid: string;
  plan: PlanKey;
  title: string;
  amountCents: number;
  status: 'pending' | 'paid' | 'cancelled';
  payMethod: 'demo';
  createdAt: string;
  paidAt?: string;
}

export interface HistoryRow {
  id: string;
  owner: string;
  name: string;
  label: string;
  birth: BirthInfo;
  key: string;
  createdAt: string;
  /** 用户备注、标签、收藏（本地演示的档案增强） */
  note?: string;
  tags?: string[];
  favorite?: boolean;
}

interface UserDb { users: UserRow[] }
interface HistoryDb { items: HistoryRow[] }
interface OrderDb { orders: OrderRow[] }

// ─── 行映射 ────────────────────────────────────────────────
function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T; } catch { return fallback; }
}

function toUser(r: RowDataPacket): UserRow {
  return {
    id: r.id, username: r.username, salt: r.salt, hash: r.password_hash,
    member: !!r.member,
    plan: r.plan || undefined,
    memberExpireAt: r.member_expire_at ? isoTime(r.member_expire_at) : undefined,
    createdAt: isoTime(r.created_at) || '',
  };
}

function toOrder(r: RowDataPacket): OrderRow {
  return {
    id: r.id, uid: r.uid, plan: r.plan, title: r.title,
    amountCents: Number(r.amount_cents) || 0,
    status: r.status, payMethod: r.pay_method,
    createdAt: isoTime(r.created_at) || '',
    paidAt: isoTime(r.paid_at),
  };
}

function toHistory(r: RowDataPacket): HistoryRow {
  return {
    id: r.id, owner: r.owner, name: r.name, label: r.label,
    birth: parseJson<BirthInfo>(r.birth, {} as BirthInfo),
    key: r.chart_key || '', createdAt: isoTime(r.created_at) || '',
    note: r.note || undefined,
    tags: r.tags ? parseJson<string[]>(r.tags, []) : undefined,
    favorite: !!r.favorite,
  };
}

// ─── 本机账号会话：数据库 zw_user_sessions ───────────────────────────
// cookie 只带随机令牌，库里只存 SHA-256 摘要，退出即删、过期即失效。
// 不再写 data/.secret，也不再依赖无状态 HMAC cookie。

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// 旧版无状态 HMAC 会话兼容已彻底移除：那种 cookie 不查库、无法撤销，
// 且 exp 没有上限；一旦 SESSION_SECRET 泄露就等于可伪造任意 uid 的永久登录。
// 现在唯一的会话来源是 zw_user_sessions，数据库异常时 fail-closed。

/** 登录：写入数据库会话并返回只给浏览器的随机令牌 */
export async function signSession(uid: string, days = 30): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await exec(
    `INSERT INTO zw_user_sessions (token_hash, user_id, expires_at, created_at)
     VALUES (?,?,?,?)`,
    [tokenHash(token), uid, sqlTime(Date.now() + days * 86400_000), sqlNow()],
  );
  // 顺手清掉过期会话，避免表无限增长
  void exec('DELETE FROM zw_user_sessions WHERE expires_at < ?', [sqlNow()]).catch(() => {});
  return token;
}

/** 校验数据库会话，返回 uid；数据库异常时按未登录处理（fail-closed） */
export async function verifySession(token?: string | null): Promise<string | null> {
  if (!token) return null;
  try {
    const rows = await query<RowDataPacket>(
      'SELECT user_id FROM zw_user_sessions WHERE token_hash = ? AND expires_at > ?',
      [tokenHash(token), sqlNow()],
    );
    return rows[0]?.user_id ? String(rows[0].user_id) : null;
  } catch (e) {
    console.error('[auth] 会话校验失败，按未登录处理：', (e as Error)?.message);
    return null;
  }
}

/** 退出：立即撤销数据库会话 */
export async function revokeSession(token?: string | null): Promise<void> {
  if (!token) return;
  try {
    await exec('DELETE FROM zw_user_sessions WHERE token_hash = ?', [tokenHash(token)]);
  } catch { /* 退出时清 cookie 已足够 */ }
}

/** 会员权益是否有效：member 为真且未过期（永久权益 expireAt 为 null） */
export function isMemberActive(row: UserRow | undefined | null): boolean {
  if (!row || !row.member) return false;
  if (row.memberExpireAt === null || row.memberExpireAt === undefined) return true;
  return Date.parse(row.memberExpireAt) > Date.now();
}

export function publicUser(row: UserRow | undefined | null): PublicUser | null {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    member: isMemberActive(row),
    memberActive: isMemberActive(row),
    plan: row.plan,
    memberExpireAt: row.memberExpireAt,
    createdAt: row.createdAt,
  };
}

// ─── 账户 ──────────────────────────────────────────────────
function passwordHash(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export async function readUsers(): Promise<UserDb> {
  return { users: (await query('SELECT * FROM zw_users ORDER BY created_at')).map(toUser) };
}

export async function findUser(uid: string): Promise<UserRow | undefined> {
  const rows = await query('SELECT * FROM zw_users WHERE id = ?', [uid]);
  return rows[0] ? toUser(rows[0]) : undefined;
}

export async function registerUser(
  username: string, password: string,
): Promise<{ ok: boolean; error?: string; user?: PublicUser }> {
  const name = username.trim();
  if (!/^[\w\u4e00-\u9fa5]{2,20}$/u.test(name)) return { ok: false, error: '用户名须为 2–20 个中英文字符' };
  if (password.length < 6 || password.length > 64) return { ok: false, error: '密码长度须为 6–64 位' };
  const dup = await query('SELECT id FROM zw_users WHERE username_lc = ?', [name.toLowerCase()]);
  if (dup.length) return { ok: false, error: '该用户名已存在' };

  const salt = crypto.randomBytes(16).toString('hex');
  const now = sqlNow();
  const id = crypto.randomUUID();
  try {
    await exec(
      `INSERT INTO zw_users
       (id, username, username_lc, salt, password_hash, member, plan, member_expire_at, created_at, updated_at)
       VALUES (?,?,?,?,?,0,NULL,NULL,?,?)`,
      [id, name, name.toLowerCase(), salt, passwordHash(password, salt), now, now],
    );
  } catch {
    return { ok: false, error: '该用户名已存在' };
  }
  return { ok: true, user: publicUser(await findUser(id)) ?? undefined };
}

/** 用户不存在时也做一次等价的 scrypt 运算，避免按响应时间枚举已注册用户名 */
const DUMMY_SALT = '5a7c9e1b3d6f8042a1c5e7b9d0f2468ac';
const DUMMY_HASH = passwordHash('not-a-real-account-password', DUMMY_SALT);

export async function verifyUser(username: string, password: string): Promise<UserRow | null> {
  const rows = await query('SELECT * FROM zw_users WHERE username_lc = ?',
    [username.trim().toLowerCase()]);
  const row = rows[0] ? toUser(rows[0]) : null;
  const got = Buffer.from(passwordHash(password, row?.salt || DUMMY_SALT));
  const want = Buffer.from(row?.hash || DUMMY_HASH);
  const matched = got.length === want.length && crypto.timingSafeEqual(got, want);
  return row && matched ? row : null;
}

/** 会员开关（本地演示，不接任何真实支付）；upgrade 默认给 30 天体验 */
export async function setMember(uid: string, member: boolean): Promise<PublicUser | null> {
  const row = await findUser(uid);
  if (!row) return null;
  const plan = member ? (row.plan || 'month') : null;
  const expireAt = member ? expireAtFor(findPlan(plan)!) : null;
  await exec(
    'UPDATE zw_users SET member = ?, plan = ?, member_expire_at = ?, updated_at = ? WHERE id = ?',
    [member ? 1 : 0, plan, sqlTime(expireAt), sqlNow(), uid],
  );
  return publicUser(await findUser(uid));
}

// ─── 模拟订单（本地收银台流程，不产生真实扣费） ───────────────
export async function readOrders(): Promise<OrderDb> {
  return { orders: (await query('SELECT * FROM zw_orders ORDER BY created_at')).map(toOrder) };
}

export async function listOrders(uid: string, limit = 20): Promise<OrderRow[]> {
  const rows = await query(
    'SELECT * FROM zw_orders WHERE uid = ? ORDER BY created_at DESC LIMIT ?', [uid, limit],
  );
  return rows.map(toOrder);
}

export async function createOrder(
  uid: string, planKey: unknown,
): Promise<{ ok: boolean; error?: string; order?: OrderRow }> {
  const plan = findPlan(planKey);
  if (!plan) return { ok: false, error: '套餐不存在' };
  // 同套餐已有待支付订单则复用，避免反复下单
  const pending = await query(
    `SELECT * FROM zw_orders WHERE uid = ? AND plan = ? AND status = 'pending'
     ORDER BY created_at DESC LIMIT 1`, [uid, plan.key],
  );
  if (pending.length) return { ok: true, order: toOrder(pending[0]) };

  const id = `ZW${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  await exec(
    `INSERT INTO zw_orders
     (id, uid, plan, title, amount_cents, status, pay_method, created_at, paid_at)
     VALUES (?,?,?,?,?,'pending','demo',?,NULL)`,
    [id, uid, plan.key, plan.title, plan.priceCents, sqlNow()],
  );
  const rows = await query('SELECT * FROM zw_orders WHERE id = ?', [id]);
  return { ok: true, order: rows[0] ? toOrder(rows[0]) : undefined };
}

export async function payOrder(
  uid: string, orderId: string,
): Promise<{ ok: boolean; error?: string; user?: PublicUser | null; order?: OrderRow }> {
  const rows = await query('SELECT * FROM zw_orders WHERE id = ? AND uid = ?', [orderId, uid]);
  if (!rows.length) return { ok: false, error: '订单不存在' };
  const order = toOrder(rows[0]);
  if (order.status === 'paid') return { ok: false, error: '订单已支付' };
  if (order.status === 'cancelled') return { ok: false, error: '订单已取消，请重新下单' };

  const plan = findPlan(order.plan)!;
  const userRow = await findUser(uid);
  if (!userRow) return { ok: false, error: '账户不存在' };

  // 续期：从当前到期日往后叠加，过期则从此刻起算
  const base = isMemberActive(userRow) && userRow.memberExpireAt
    ? Math.max(Date.now(), Date.parse(userRow.memberExpireAt))
    : Date.now();
  const expireAt = expireAtFor(plan, base);
  await exec(
    'UPDATE zw_users SET member = 1, plan = ?, member_expire_at = ?, updated_at = ? WHERE id = ?',
    [plan.key, sqlTime(expireAt), sqlNow(), uid],
  );
  await exec(
    `UPDATE zw_orders SET status = 'paid', paid_at = ? WHERE id = ? AND uid = ?`,
    [sqlNow(), orderId, uid],
  );
  const paid = await query('SELECT * FROM zw_orders WHERE id = ?', [orderId]);
  return {
    ok: true, user: publicUser(await findUser(uid)),
    order: paid[0] ? toOrder(paid[0]) : undefined,
  };
}

export async function cancelOrder(uid: string, orderId: string): Promise<boolean> {
  const rows = await query(
    `SELECT status FROM zw_orders WHERE id = ? AND uid = ? AND status = 'pending'`, [orderId, uid],
  );
  if (!rows.length) return false;
  await exec(
    `UPDATE zw_orders SET status = 'cancelled' WHERE id = ? AND uid = ? AND status = 'pending'`,
    [orderId, uid],
  );
  return true;
}

// ─── 命盘历史 ──────────────────────────────────────────────
export function newVisitorId(): string {
  return crypto.randomUUID();
}

export async function readHistory(): Promise<HistoryDb> {
  return { items: (await query('SELECT * FROM zw_history ORDER BY created_at')).map(toHistory) };
}

export async function listHistory(owner: string, limit = 50): Promise<HistoryRow[]> {
  const rows = await query(
    'SELECT * FROM zw_history WHERE owner = ? ORDER BY created_at DESC LIMIT ?', [owner, limit],
  );
  return rows.map(toHistory);
}

export async function addHistory(
  owner: string, item: Omit<HistoryRow, 'id' | 'owner' | 'createdAt'>,
): Promise<HistoryRow> {
  // 同一张盘 5 分钟内重复起盘不重复记账（刷新/恢复历史时会再触发一次）
  const recent = await query(
    `SELECT * FROM zw_history WHERE owner = ? AND chart_key = ? AND created_at >= ?
     ORDER BY created_at DESC LIMIT 1`,
    [owner, item.key, sqlTime(Date.now() - 5 * 60_000)],
  );
  if (recent.length) return toHistory(recent[0]);

  const id = crypto.randomUUID();
  await exec(
    `INSERT INTO zw_history
     (id, owner, chart_key, name, label, birth, note, tags, favorite, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [id, owner, item.key, item.name, item.label, JSON.stringify(item.birth),
      item.note || null, item.tags ? JSON.stringify(item.tags) : null,
      item.favorite ? 1 : 0, sqlNow()],
  );
  // 每用户最多保留 60 条，避免表无限增长
  await exec(
    `DELETE FROM zw_history WHERE owner = ? AND id NOT IN
     (SELECT id FROM (SELECT id FROM zw_history WHERE owner = ? ORDER BY created_at DESC LIMIT 60) t)`,
    [owner, owner],
  );
  const rows = await query('SELECT * FROM zw_history WHERE id = ?', [id]);
  return rows[0] ? toHistory(rows[0]) : {
    ...item, id, owner, createdAt: new Date().toISOString(),
  };
}

/** 更新档案备注 / 标签 / 收藏 */
export async function patchHistory(
  owner: string,
  id: string,
  patch: { note?: string; tags?: string[]; favorite?: boolean },
): Promise<HistoryRow | null> {
  const rows = await query('SELECT * FROM zw_history WHERE id = ? AND owner = ?', [id, owner]);
  if (!rows.length) return null;
  const cur = toHistory(rows[0]);
  const note = patch.note !== undefined ? String(patch.note).slice(0, 500) : cur.note;
  const tags = patch.tags !== undefined
    ? [...new Set(patch.tags.map(t => String(t).trim()).filter(Boolean))].slice(0, 8)
    : cur.tags;
  const favorite = patch.favorite !== undefined ? !!patch.favorite : cur.favorite;
  await exec(
    'UPDATE zw_history SET note = ?, tags = ?, favorite = ? WHERE id = ? AND owner = ?',
    [note || null, tags ? JSON.stringify(tags) : null, favorite ? 1 : 0, id, owner],
  );
  const updated = await query('SELECT * FROM zw_history WHERE id = ?', [id]);
  return updated[0] ? toHistory(updated[0]) : null;
}

export async function removeHistory(owner: string, id: string): Promise<boolean> {
  await exec('DELETE FROM zw_history WHERE id = ? AND owner = ?', [id, owner]);
  const rows = await query('SELECT id FROM zw_history WHERE id = ?', [id]);
  return !rows.length;
}

/** 登录后把匿名访客的历史并入账户 */
export async function mergeVisitorHistory(vid: string, uid: string): Promise<number> {
  const from = `v:${vid}`;
  const to = `u:${uid}`;
  const rows = await query('SELECT id FROM zw_history WHERE owner = ?', [from]);
  if (!rows.length) return 0;
  await exec('UPDATE zw_history SET owner = ? WHERE owner = ?', [to, from]);
  return rows.length;
}

export const COOKIE = {
  session: 'zw_session',
  visitor: 'zw_vid',
} as const;
