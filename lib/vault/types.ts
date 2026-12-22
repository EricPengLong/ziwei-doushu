/**
 * 用户资产库（Vault）的共享数据模型。
 *
 * 同一份结构同时存在于两处（都在 MySQL zhiwei 库）：
 *  - 本机资产库 zw_local_vault（按访客/账号隔离，免登录、刷新不丢）
 *  - 云端资产库 zw_cloud_charts / zw_cloud_events / zw_cloud_meta（登录后跨设备同步）
 * 两边通过 mergeVault 做幂等合并，冲突时取 updatedAt 较新的一份。
 */
import type { BirthInfo } from '@/lib/ziwei/types';

export interface VaultMessage {
  role: 'user' | 'assistant';
  content: string;
  hidden?: boolean;
  at: string;
}

export interface VaultFortune {
  year: number;
  focus: string;
  text: string;
  at: string;
}

export interface VaultChart {
  key: string;
  name: string;
  label: string;
  birth: BirthInfo;
  note?: string;
  tags?: string[];
  favorite?: boolean;
  messages: VaultMessage[];
  fortunes: VaultFortune[];
  lastOpenedAt: string;
  updatedAt: string;
}

export type VaultEventKind =
  | 'chart' | 'ai' | 'fortune' | 'checkin' | 'share' | 'compat' | 'feedback';

export interface VaultEvent {
  id: string;
  kind: VaultEventKind;
  chartKey?: string;
  title: string;
  detail?: string;
  /** 本地日期 YYYY-MM-DD，签到去重用 */
  day?: string;
  at: string;
  payload?: Record<string, unknown>;
}

/** 套餐标识，与 lib/server/plans.ts 的 PlanKey 对齐 */
export type EntitlementPlan = 'month' | 'year' | 'forever';

/**
 * 会员权益快照。放进 Vault 是为了让它跟着命盘一起跨设备同步：
 * 在 A 设备开的会员，B 设备登录同一云账号后仍然是会员。
 * 收银台目前是模拟流程，权益判定本就不具备防伪造意义；接入真实支付后
 * 应改由服务端凭订单/支付凭证核验，不再以这份客户端快照为准。
 */
export interface VaultEntitlement {
  active: boolean;
  plan: EntitlementPlan | null;
  /** null 表示永久有效 */
  expireAt: string | null;
  updatedAt: string;
}

export interface Vault {
  charts: Record<string, VaultChart>;
  events: VaultEvent[];
  lastChartKey?: string;
  points: number;
  streak: number;
  lastCheckin?: string;
  entitlement?: VaultEntitlement;
  updatedAt: string;
}

/** 权益是否在有效期内；expireAt 为空表示永久。 */
export function entitlementActive(e?: VaultEntitlement | null, now = Date.now()): boolean {
  if (!e || !e.active) return false;
  if (!e.expireAt) return true;
  const t = Date.parse(e.expireAt);
  return Number.isNaN(t) ? true : t > now;
}

export function emptyVault(): Vault {
  return {
    charts: {}, events: [],
    points: 0, streak: 0,
    updatedAt: new Date().toISOString(),
  };
}

/** 幂等合并：档案取较新版本，事件按 id 去重，积分取较大值。 */
export function mergeVault(a: Vault, b: Vault): Vault {
  const charts: Record<string, VaultChart> = {};
  for (const [key, row] of Object.entries(a.charts || {})) charts[key] = row;
  for (const [key, row] of Object.entries(b.charts || {})) {
    const prev = charts[key];
    if (!prev || (row.updatedAt || '') > (prev.updatedAt || '')) charts[key] = row;
  }

  const byId = new Map<string, VaultEvent>();
  for (const e of [...(a.events || []), ...(b.events || [])]) {
    if (e?.id && !byId.has(e.id)) byId.set(e.id, e);
  }
  const events = [...byId.values()]
    .sort((x, y) => (y.at || '').localeCompare(x.at || ''))
    .slice(0, 300);

  const lastCheckin = [a.lastCheckin, b.lastCheckin].filter(Boolean).sort().pop();
  const ea = a.entitlement, eb = b.entitlement;
  const entitlement = ea && eb
    ? ((eb.updatedAt || '') >= (ea.updatedAt || '') ? eb : ea)
    : (ea || eb);
  return {
    charts,
    events,
    lastChartKey: a.lastChartKey || b.lastChartKey,
    points: Math.max(a.points || 0, b.points || 0),
    streak: Math.max(a.streak || 0, b.streak || 0),
    lastCheckin,
    entitlement,
    updatedAt: [a.updatedAt, b.updatedAt].filter(Boolean).sort().pop()
      || new Date().toISOString(),
  };
}

/** 档案唯一键，与 13 维断语数据集检索键保持一致 */
export function chartKeyOf(birth: BirthInfo): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${birth.year}-${pad(birth.month)}-${pad(birth.day)}-${birth.hour}-${birth.gender}`;
}

export function shortId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 站点统一时区。Docker 容器默认 UTC、浏览器多为 UTC+8，
 * 若直接用 getFullYear/getMonth/getDate 会让 SSR 与 CSR 算出不同的「今天」，
 * 进而触发 React #418 水合文本不一致，并导致签到日期错位。
 */
export const SITE_TZ = 'Asia/Shanghai';

/** 按站点时区取本地日期 YYYY-MM-DD，服务端与浏览器结果一致。 */
export function todayKey(d = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SITE_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value || '00';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/** 按站点时区取当前年份，用于默认流年。 */
export function siteYear(): number {
  return Number(todayKey().slice(0, 4));
}

/** 统一的时间文案渲染，避免 SSR/CSR 时区差异造成水合不一致。 */
export function formatWhen(iso?: string, mode: 'date' | 'time' | 'datetime' = 'datetime'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const base: Intl.DateTimeFormatOptions = { timeZone: SITE_TZ, hour12: false };
  const opts: Intl.DateTimeFormatOptions = mode === 'time'
    ? { ...base, hour: '2-digit', minute: '2-digit', second: '2-digit' }
    : { ...base, year: 'numeric', month: '2-digit', day: '2-digit',
        ...(mode === 'datetime' ? { hour: '2-digit', minute: '2-digit' } : {}) };
  return new Intl.DateTimeFormat('zh-CN', opts).format(d);
}
