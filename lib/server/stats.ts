/**
 * 运营统计 + 每日配额 —— MySQL zhiwei.zw_api_usage
 *
 * 每次调用以一条原子 upsert 写库，站点总量记在 __site__ 身份下，
 * 配额按真实 owner（u:<uid> / v:<vid>）统计，两者互不干扰。
 * 不再写 data/stats.json；容器重建、多实例部署都共享同一份计数。
 * 所有函数均为 async，调用方必须 await（或明确 fire-and-forget）。
 */
import type { RowDataPacket } from 'mysql2/promise';
import { query, exec, sqlNow } from './mysql';

const KEEP_DAYS = 30;
/** 站点总量单独用一个身份存，避免与配额口径互相污染 */
export const SITE_OWNER = '__site__';

/**
 * 匿名访客的共享配额身份。
 * 匿名 owner 是 v:<vid>，而 vid 由浏览器 cookie 提供——攻击者丢掉 cookie
 * 就能拿到一个全新的 owner，个人每日配额等于可以无限重置，AI Key 会被刷爆。
 * 因此对消耗外部资源的 4 类接口，匿名一律按全站共享额度记账。
 * 登录用户仍按 u:<uid> 独立计算，不受匿名共享池影响。
 */
export const ANON_OWNER = '__anon__';
const ANON_SCOPES = new Set<UsageScope>(['interpret', 'heming', 'fortune', 'duanyu']);
const ANON_DAILY_LIMITS: Partial<Record<UsageScope, number>> = {
  interpret: 50, heming: 20, fortune: 20, duanyu: 200,
};
const isAnonymousOwner = (owner: string): boolean => owner.startsWith('v:');
const sharedQuota = (owner: string, scope: UsageScope): boolean =>
  isAnonymousOwner(owner) && ANON_SCOPES.has(scope);

export type UsageScope = 'interpret' | 'heming' | 'fortune' | 'duanyu' | 'orders' | 'history' | 'auth';

export interface QuotaRule { free: number; member: number; label: string }

/** 每日调用配额（member 指权益在有效期内的登录会员） */
export const QUOTAS: Record<UsageScope, QuotaRule> = {
  interpret: { free: 5, member: 60, label: 'AI 解读' },
  heming: { free: 2, member: 30, label: 'AI 合盘' },
  fortune: { free: 2, member: 30, label: '流年运势' },
  duanyu: { free: 20, member: 300, label: '13 维断语' },
  orders: { free: 30, member: 60, label: '订单操作' },
  history: { free: 60, member: 120, label: '命盘档案' },
  auth: { free: 30, member: 60, label: '账户操作' },
};

/** 本地自然日键（东八区），供统计读写与自检脚本共用同一口径 */
export function dayKey(d = new Date()): string {
  // 用本地日期而非 UTC，避免东八区凌晨被算到前一天
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function bump(day: string, owner: string, scope: UsageScope, ok: boolean): Promise<void> {
  await exec(
    `INSERT INTO zw_api_usage (\`day\`, owner, scope, total, errors, updated_at)
     VALUES (?,?,?,1,?,?)
     ON DUPLICATE KEY UPDATE
       total = total + 1,
       errors = errors + VALUES(errors),
       updated_at = VALUES(updated_at)`,
    [day, owner, scope, ok ? 0 : 1, sqlNow()],
  );
}

/** 记录一次接口调用；ok=false 额外记入失败数。统计失败绝不影响主流程 */
export async function recordApi(scope: UsageScope, owner?: string | null, ok = true): Promise<void> {
  try {
    const day = dayKey();
    await bump(day, SITE_OWNER, scope, ok);
    if (owner && owner !== SITE_OWNER) {
      await bump(day, owner.slice(0, 80), scope, ok);
      // 匿名调用同时记进共享池：换 vid 也绕不过每日硬上限
      if (sharedQuota(owner, scope)) await bump(day, ANON_OWNER, scope, ok);
    }
    // 只保留最近 30 天，异步清理不阻塞请求
    const cutoff = dayKey(new Date(Date.now() - KEEP_DAYS * 86400_000));
    void exec('DELETE FROM zw_api_usage WHERE `day` < ?', [cutoff]).catch(() => {});
  } catch { /* 统计写入失败不影响主流程 */ }
}

/** 某个身份当天各接口的已用次数 */
export async function usageToday(owner: string): Promise<Partial<Record<UsageScope, number>>> {
  try {
    const rows = await query<RowDataPacket>(
      'SELECT scope, total FROM zw_api_usage WHERE `day` = ? AND owner = ?',
      [dayKey(), owner],
    );
    const out: Partial<Record<UsageScope, number>> = {};
    for (const r of rows) out[String(r.scope) as UsageScope] = Number(r.total) || 0;
    return out;
  } catch { return {}; }
}

export interface QuotaCheck {
  ok: boolean;
  used: number;
  limit: number;
  scope: UsageScope;
  label: string;
  member: boolean;
  /** 命中匿名共享池（提示文案要引导登录，而不是只说开通会员） */
  anonymous: boolean;
}

/** 只检查不计数；通过后再由调用方 recordApi 记账 */
export async function checkQuota(owner: string, scope: UsageScope, member: boolean): Promise<QuotaCheck> {
  const rule = QUOTAS[scope];
  const anonymous = sharedQuota(owner, scope);
  const used = (await usageToday(anonymous ? ANON_OWNER : owner))[scope] || 0;
  const limit = anonymous
    ? (ANON_DAILY_LIMITS[scope] ?? rule.free)
    : (member ? rule.member : rule.free);
  return { ok: used < limit, used, limit, scope, label: rule.label, member, anonymous };
}

export interface DaySeries {
  date: string;
  total: number;
  errors: number;
  scopes: Partial<Record<UsageScope, number>>;
}

export async function recentDays(count = 7): Promise<DaySeries[]> {
  const from = dayKey(new Date(Date.now() - (count - 1) * 86400_000));
  let rows: RowDataPacket[] = [];
  try {
    rows = await query<RowDataPacket>(
      `SELECT \`day\`, scope, total, errors FROM zw_api_usage
       WHERE owner = ? AND \`day\` >= ? ORDER BY \`day\``,
      [SITE_OWNER, from],
    );
  } catch { /* 数据库不可用时返回全 0 序列 */ }
  const byDay = new Map<string, { scopes: Partial<Record<UsageScope, number>>; errors: number }>();
  for (const r of rows) {
    const d = String(r.day).slice(0, 10);
    const bucket = byDay.get(d) || { scopes: {}, errors: 0 };
    const s = String(r.scope) as UsageScope;
    bucket.scopes[s] = Number(r.total) || 0;
    bucket.errors += Number(r.errors) || 0;
    byDay.set(d, bucket);
  }
  const out: DaySeries[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = dayKey(new Date(Date.now() - i * 86400_000));
    const b = byDay.get(date);
    const scopes = b?.scopes || {};
    out.push({
      date,
      total: Object.values(scopes).reduce((a, n) => a + (n || 0), 0),
      errors: b?.errors || 0,
      scopes,
    });
  }
  return out;
}

export async function todayTotals(): Promise<{ scopes: Partial<Record<UsageScope, number>>; total: number }> {
  const scopes: Partial<Record<UsageScope, number>> = {};
  try {
    const rows = await query<RowDataPacket>(
      'SELECT scope, total FROM zw_api_usage WHERE `day` = ? AND owner = ?',
      [dayKey(), SITE_OWNER],
    );
    for (const r of rows) scopes[String(r.scope) as UsageScope] = Number(r.total) || 0;
  } catch { /* 看板降级为 0 */ }
  return { scopes, total: Object.values(scopes).reduce((a, n) => a + (n || 0), 0) };
}
