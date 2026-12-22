/**
 * 服务端防护：频率限制、请求体大小、可选 HMAC 签名
 *
 * 限流窗口存 MySQL zhiwei.zw_rate_limits（原子 upsert），多实例共享同一计数；
 * 数据库不可用时自动降级到进程内滑动窗口，保证接口仍可用。
 * 设置环境变量 API_SIGN_SECRET 后，写接口会要求
 *   x-zw-ts   = 毫秒时间戳（±5 分钟）
 *   x-zw-sign = HMAC_SHA256(secret, `${ts}.${rawBody}`) 的 hex
 * 本地直接访问浏览器不设该变量即可，保持开箱可用。
 *
 * 安全边界：客户端 IP **只认 proxy.ts 注入的 x-zw-client-ip**。
 * 公网直连时任何人都能伪造 x-forwarded-for / x-real-ip，若采信它们，
 * 限流、失败锁定、发信频率与验证码绑定都能被「每请求换一个 IP」轻松绕过。
 * 直连模式下拿不到可信来源 IP，因此用服务端签发的 zw_vid 做二级分桶：
 * 单个刷子只打满自己的桶，不会连累正常访客；@global 桶独立统计全站总量，
 * 作为洪水级流量的最后熔断线。有可信反代（TRUST_PROXY=1）后自动恢复按真实 IP 分桶。
 */
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import type { RowDataPacket } from 'mysql2/promise';
import { query, exec } from './mysql';

interface RateResult { ok: boolean; remaining: number; retryAfter: number }
interface Bucket { n: number; reset: number }

/** 数据库不可用时的进程内降级窗口 */
const fallback = new Map<string, Bucket>();
let lastSweep = 0;

/** 直连（无可信反代）时所有请求共用的 IP 标识 */
export const DIRECT_IP = 'direct';
/** proxy.ts 注入的可信客户端 IP 头；客户端自带同名头会被 proxy 先删掉 */
export const CLIENT_IP_HEADER = 'x-zw-client-ip';
const IP_SHAPE = /^[A-Za-z0-9.:_-]{1,64}$/;

export function normalizeIp(value: unknown): string {
  const s = String(value ?? '').trim().slice(0, 64);
  // IPv6 带 zone / 端口等异常格式一律归到 direct，避免把任意字符串塞进限流 key
  return IP_SHAPE.test(s) && s !== '@global' ? s : DIRECT_IP;
}

export function clientIp(req: Request): string {
  return normalizeIp(req.headers.get(CLIENT_IP_HEADER));
}

/**
 * 限流分桶维度。旧实现里单桶 key 恒为 `scope:direct`、全局桶与它同步 +1，
 * 两者 hits 永远相等且全局阈值是 6 倍，导致「全局兜底」在数学上完全不起作用，
 * 且所有访客共用一个桶——单机刷接口就能让全站 429。
 * 这里在直连模式补上 zw_vid（服务端签发的 httpOnly cookie）作为二级维度：
 * 丢弃 cookie 只会落到 no-vid 桶，@global 仍累计全部请求。
 */
function bucketSubject(req: Request): string {
  const ip = clientIp(req);
  if (ip !== DIRECT_IP) return ip; // 有可信反代：按真实 IP 分桶
  const raw = /(?:^|;\s*)zw_vid=([^;]+)/.exec(req.headers.get('cookie') || '')?.[1] || '';
  const vid = /^[A-Za-z0-9_-]{1,48}$/.test(raw) ? raw : 'no-vid';
  return `direct:${vid}`;
}

function fallbackHit(key: string, limit: number, windowMs: number, now: number): RateResult {
  let b = fallback.get(key);
  if (!b || b.reset <= now) {
    b = { n: 0, reset: now + windowMs };
    fallback.set(key, b);
  }
  b.n += 1;
  if (fallback.size > 2000) {
    for (const [k, v] of fallback) if (v.reset <= now) fallback.delete(k);
  }
  return { ok: b.n <= limit, remaining: Math.max(0, limit - b.n), retryAfter: Math.ceil((b.reset - now) / 1000) };
}

export async function rateLimit(
  req: Request,
  scope: string,
  limit: number,
  windowMs = 60_000,
): Promise<RateResult> {
  const key = `${scope}:${bucketSubject(req)}`.slice(0, 160);
  // 站点级熔断桶：统计全站总量，与按访客分桶相互独立（不再同步恒等）。
  // 阈值取单桶上限的 30 倍（至少 600 次/分钟）：正常流量触及不到，
  // 但持续换 vid / 伪造头部的洪水流量仍会被整体拦下。
  const globalKey = `${scope}:@global`.slice(0, 160);
  const globalLimit = Math.max(limit * 30, 600);
  const now = Date.now();
  const expires = now + windowMs;
  try {
    // 一条原子 SQL 同时累加「当前来源」与「全站」两个桶：
    // 窗口未过期则 +1，已过期则从 1 重新计数
    await exec(
      `INSERT INTO zw_rate_limits (bucket, hits, reset_at) VALUES (?, 1, ?), (?, 1, ?)
       ON DUPLICATE KEY UPDATE
         hits = IF(reset_at <= ?, 1, hits + 1),
         reset_at = IF(reset_at <= ?, ?, reset_at)`,
      [key, expires, globalKey, expires, now, now, expires],
    );
    const rows = await query<RowDataPacket>(
      'SELECT bucket, hits, reset_at FROM zw_rate_limits WHERE bucket IN (?, ?)',
      [key, globalKey],
    );
    const pick = (bucket: string) => rows.find(r => String(r.bucket) === bucket);
    const hits = Number(pick(key)?.hits) || 0;
    const globalHits = Number(pick(globalKey)?.hits) || 0;
    const reset = Number(pick(key)?.reset_at) || expires;
    // 每分钟异步清一次过期窗口
    if (now - lastSweep > 60_000) {
      lastSweep = now;
      void exec('DELETE FROM zw_rate_limits WHERE reset_at < ?', [now]).catch(() => {});
    }
    return {
      ok: hits <= limit && globalHits <= globalLimit,
      remaining: Math.max(0, Math.min(limit - hits, globalLimit - globalHits)),
      retryAfter: Math.ceil((reset - now) / 1000),
    };
  } catch {
    const a = fallbackHit(key, limit, windowMs, now);
    const b = fallbackHit(globalKey, globalLimit, windowMs, now);
    return {
      ok: a.ok && b.ok,
      remaining: Math.min(a.remaining, b.remaining),
      retryAfter: Math.max(a.retryAfter, b.retryAfter),
    };
  }
}

export async function rateLimitOrResponse(
  req: Request, scope: string, limit: number,
): Promise<NextResponse | null> {
  const r = await rateLimit(req, scope, limit);
  if (r.ok) return null;
  return NextResponse.json(
    { error: `请求过于频繁，请 ${r.retryAfter} 秒后再试` },
    { status: 429, headers: { 'Retry-After': String(r.retryAfter) } },
  );
}

/** 读取并校验请求体（含大小上限与可选签名） */
export async function parseBody<T>(
  req: Request,
  maxBytes = 256_000,
): Promise<{ ok: true; body: T; raw: string } | { ok: false; error: string; status: number }> {
  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    return { ok: false, error: '请求体过大', status: 413 };
  }
  let raw = '';
  try {
    raw = await req.text();
  } catch {
    return { ok: false, error: '请求体读取失败', status: 400 };
  }
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { ok: false, error: '请求体过大', status: 413 };
  }
  if (!raw.trim()) return { ok: true, body: {} as T, raw };

  const secret = process.env.API_SIGN_SECRET;
  if (secret) {
    const ts = req.headers.get('x-zw-ts') || '';
    const sig = req.headers.get('x-zw-sign') || '';
    const age = Math.abs(Date.now() - Number(ts));
    const expected = crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (!Number.isFinite(age) || age > 300_000 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: '签名校验失败', status: 401 };
    }
  }

  try {
    return { ok: true, body: JSON.parse(raw) as T, raw };
  } catch {
    return { ok: false, error: 'JSON 格式不正确', status: 400 };
  }
}
