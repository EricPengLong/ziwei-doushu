/**
 * 注册 / 登录的验证与防攻击层（数据全部落在 MySQL zhiwei）
 *
 * 验证方式：
 *  1. 图形验证码：所有认证入口必填，答案只存加盐 SHA-256，绑定场景与来源 IP，
 *     2 分钟过期、最多试 3 次、验证通过即删除（一次性，防重放）。
 *  2. 邮箱验证码 OTP：注册 / 重置密码可用，6 位数字只存哈希，10 分钟有效、
 *     最多试 5 次、3 分钟发送冷却、同 IP 每小时 10 封上限。默认由自托管直投真实发信，
 *     配了 SMTP_* 走标准中继；MAIL_TRANSPORT=off 才进入演示模式。
 *     验证码明文只对「持有独立 E2E_PEEK_TOKEN + 收件地址是 .test 保留域名」的自检请求可见，
 *     真实邮箱（含临时邮箱服务）在生产发信模式下一律不回显，避免自检令牌变成改密后门。
 *
 * 防攻击：
 *  - 密码策略（8–64 位、字母+数字、弱口令黑名单）
 *  - 账号与 IP 双维度失败锁定 + 指数退避
 *  - 统一错误文案 + 恒定时间比较，防账号枚举与时序侧信道
 *  - CSRF 同源校验（Origin/Referer 与 Host 一致）
 *  - 蜜罐字段、请求体大小限制、逐 IP 限流（复用 zw_rate_limits）
 *  - 认证审计日志 zw_auth_audit
 */
import crypto from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { query, exec, sqlNow } from './mysql';
import { clientIp, DIRECT_IP } from './guard';
import { mailConfigured, mailMode, sendVerificationMail } from './mailer';

export const CAPTCHA_TTL_MS = 120_000;
export const EMAIL_CODE_TTL_MS = 600_000;
const CAPTCHA_MAX_ATTEMPTS = 3;
const CODE_MAX_ATTEMPTS = 5;
const CODE_COOLDOWN_MS = 180_000; // 与前端「3 分钟重发倒计时」保持一致
const IP_MAIL_LIMIT_PER_HOUR = 10;
/** 直连模式拿不到可信来源 IP，全站共用一小时发信硬上限（仍按邮箱单独冷却） */
const GLOBAL_MAIL_LIMIT_PER_HOUR = 60;
const LOCK_THRESHOLD = 5;
/** 同 IP 下可能有多位真实用户（NAT / 家庭宽带），阈值放宽避免互相牵连 */
const IP_LOCK_THRESHOLD = 20;
const BASE_LOCK_MS = 30_000;
const MAX_LOCK_MS = 30 * 60_000;

/**
 * 记录「这封验证码没发出去」的邮箱。直投通道遇到无 MX / 对方拒收时，
 * 注册环节据此临时降级为图形验证码兜底，避免用户被一封收不到的邮件卡死；
 * 找回密码仍然必须校验邮箱验证码，绝不降级（否则等同于任意改密）。
 */
const deliveryFailures = new Map<string, number>();
export function deliveryFailedRecently(email: string): boolean {
  const key = email.trim().toLowerCase();
  const at = deliveryFailures.get(key);
  if (!at) return false;
  if (Date.now() - at > EMAIL_CODE_TTL_MS) { deliveryFailures.delete(key); return false; }
  return true;
}

const CAPTCHA_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const WEAK_PASSWORDS = new Set([
  '12345678', '123456789', '87654321', 'password', 'password1', 'passw0rd',
  'qwerty123', 'abc12345', '11111111', '00000000', 'admin123', 'ziwei1234',
  'test1234', 'iloveyou1', 'a1234567', '12345678a',
]);

export interface Challenge {
  id: string;
  svg: string;
  ttl: number;
  /** 明文只在服务内部使用；是否下发给自检请求由路由决定 */
  answer: string;
}

export interface Verdict { ok: boolean; error?: string }

/** 未显式配置 AUTH_PEPPER 时用进程内随机值，绝不使用公开可猜的硬编码常量 */
let ephemeralPepper: string | undefined;
function pepper(): string {
  const configured = process.env.AUTH_PEPPER || process.env.SESSION_SECRET;
  if (configured) return configured;
  if (!ephemeralPepper) ephemeralPepper = crypto.randomBytes(32).toString('hex');
  return ephemeralPepper;
}

/** 加盐摘要：短验证码不能直接存 SHA-256 明文摘要，否则可离线爆破 */
function digest(kind: string, value: string): string {
  return crypto.createHash('sha256').update(`${pepper()}|${kind}|${value}`).digest('hex');
}

function constantEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function randomInt(max: number): number { return crypto.randomInt(0, max); }

function normalizeAnswer(raw: unknown): string {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

/**
 * 5×7 点阵字模（覆盖 CAPTCHA_ALPHABET 全部 32 个字符）。
 * 图形验证码不再用 <text> 输出答案：之前答案是明文 <text> 节点，
 * 解析 SVG DOM 就能 100% 还原，图形验证码对自动化脚本形同虚设。
 * 改成几何方块后，机器必须做图像识别才能还原，人眼仍可直接读。
 */
const DOT_GLYPHS: Record<string, string> = {
  '2': '01110/10001/00001/00010/00100/01000/11111',
  '3': '11110/00001/00001/01110/00001/00001/11110',
  '4': '00010/00110/01010/10010/11111/00010/00010',
  '5': '11111/10000/10000/11110/00001/00001/11110',
  '6': '00110/01000/10000/11110/10001/10001/01110',
  '7': '11111/00001/00010/00100/01000/01000/01000',
  '8': '01110/10001/10001/01110/10001/10001/01110',
  '9': '01110/10001/10001/01111/00001/00010/01100',
  A: '01110/10001/10001/11111/10001/10001/10001',
  B: '11110/10001/10001/11110/10001/10001/11110',
  C: '01111/10000/10000/10000/10000/10000/01111',
  D: '11110/10001/10001/10001/10001/10001/11110',
  E: '11111/10000/10000/11110/10000/10000/11111',
  F: '11111/10000/10000/11110/10000/10000/10000',
  G: '01111/10000/10000/10111/10001/10001/01111',
  H: '10001/10001/10001/11111/10001/10001/10001',
  J: '00111/00010/00010/00010/00010/10010/01100',
  K: '10001/10010/10100/11000/10100/10010/10001',
  L: '10000/10000/10000/10000/10000/10000/11111',
  M: '10001/11011/10101/10101/10001/10001/10001',
  N: '10001/11001/10101/10011/10001/10001/10001',
  P: '11110/10001/10001/11110/10000/10000/10000',
  Q: '01110/10001/10001/10001/10101/10010/01101',
  R: '11110/10001/10001/11110/10100/10010/10001',
  S: '01111/10000/10000/01110/00001/00001/11110',
  T: '11111/00100/00100/00100/00100/00100/00100',
  U: '10001/10001/10001/10001/10001/10001/01110',
  V: '10001/10001/10001/10001/10001/01010/00100',
  W: '10001/10001/10001/10101/10101/11011/10001',
  X: '10001/10001/01010/00100/01010/10001/10001',
  Y: '10001/10001/01010/00100/00100/00100/00100',
  Z: '11111/00001/00010/00100/01000/10000/11111',
};

/** 把单个字符画成点阵 <rect> 集合，SVG 中不出现任何可读文本节点 */
function dotGlyph(ch: string, x: number, y: number, fill: string, opacity: number): string {
  const rows = (DOT_GLYPHS[ch] || DOT_GLYPHS['2']).split('/');
  const cell = 3;
  const out: string[] = [];
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 5; c++) {
      if (rows[r]?.[c] === '1') {
        out.push(`<rect x="${x + c * cell}" y="${y + r * cell}" width="${cell - 0.35}" height="${cell - 0.35}" fill="${fill}" fill-opacity="${opacity}"/>`);
      }
    }
  }
  return out.join('');
}

/** 生成 SVG 图形验证码：点阵字符 + 旋转错位 + 干扰线/噪点 + 点阵诱饵字符 */
function renderCaptchaSvg(answer: string): string {
  const W = 148, H = 46;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="图形验证码">`,
    `<rect width="${W}" height="${H}" rx="6" fill="#f5f1e8"/>`,
  ];
  const palette = ['#5b4636', '#7a3f3f', '#3c5a4b', '#3b4d6b', '#6b4a70'];
  for (let i = 0; i < 4; i++) {
    const x1 = randomInt(W), y1 = randomInt(H), x2 = randomInt(W), y2 = randomInt(H);
    parts.push(`<path d="M${x1} ${y1} Q${randomInt(W)} ${randomInt(H)} ${x2} ${y2}" stroke="${palette[randomInt(palette.length)]}" stroke-opacity=".28" stroke-width="${1 + randomInt(2)}" fill="none"/>`);
  }
  for (let i = 0; i < 22; i++) {
    parts.push(`<circle cx="${randomInt(W)}" cy="${randomInt(H)}" r="${0.6 + randomInt(2)}" fill="${palette[randomInt(palette.length)]}" fill-opacity=".2"/>`);
  }
  // 诱饵也是点阵图形，随机散落，与答案一样不含明文
  for (let i = 0; i < 2; i++) {
    const c = CAPTCHA_ALPHABET[randomInt(CAPTCHA_ALPHABET.length)];
    parts.push(dotGlyph(c, 4 + randomInt(W - 22), 3 + randomInt(H - 24), '#9b8d79', 0.3));
  }
  // 答案按基线等距排布，人眼可读；DOM 里只有 <rect>/<g>，没有任何 <text>
  for (let i = 0; i < answer.length; i++) {
    const x = 14 + i * 33 + randomInt(4);
    const y = 11 + randomInt(4);
    const rot = randomInt(21) - 10;
    parts.push(`<g transform="rotate(${rot} ${x + 8} ${y + 10})">`);
    parts.push(dotGlyph(answer[i], x, y, palette[randomInt(palette.length)], 0.93));
    parts.push('</g>');
  }
  parts.push('</svg>');
  return parts.join('');
}

/** 创建图形验证码；同时顺手清理过期挑战，避免表无限增长 */
export async function newCaptcha(scene: string, ip: string): Promise<Challenge> {
  const answer = Array.from({ length: 4 }, () => CAPTCHA_ALPHABET[randomInt(CAPTCHA_ALPHABET.length)]).join('');
  const id = crypto.randomUUID();
  const now = Date.now();
  await exec(
    `INSERT INTO zw_captcha (id, scene, answer_hash, ip, attempts, expires_at, created_at)
     VALUES (?,?,?,?,0,?,?)`,
    [id, scene.slice(0, 32), digest('captcha', answer), ip.slice(0, 64), now + CAPTCHA_TTL_MS, sqlNow()],
  );
  if (randomInt(10) === 0) void exec('DELETE FROM zw_captcha WHERE expires_at < ?', [now]).catch(() => {});
  return { id, svg: renderCaptchaSvg(answer), ttl: CAPTCHA_TTL_MS / 1000, answer };
}

/** 校验并消费图形验证码。任何失败都会累加尝试次数，超过上限立即作废。 */
export async function checkCaptcha(input: {
  id?: unknown; answer?: unknown; scene: string; ip: string;
}): Promise<Verdict> {
  const id = String(input.id || '').slice(0, 36);
  const answer = normalizeAnswer(input.answer);
  if (!id || !answer) return { ok: false, error: '请填写图形验证码' };
  const rows = await query<RowDataPacket>(
    'SELECT scene, answer_hash, ip, attempts, expires_at FROM zw_captcha WHERE id = ?', [id],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: '验证码已失效，请点击图片重新获取' };
  const now = Date.now();
  if (String(row.scene) !== input.scene || String(row.ip) !== input.ip.slice(0, 64)) {
    // 不作废挑战：避免拿到 id 的人用错误场景把别人的验证码提前弄失效
    return { ok: false, error: '验证码与当前操作不匹配，请重新获取' };
  }
  if (Number(row.expires_at) <= now) {
    await exec('DELETE FROM zw_captcha WHERE id = ?', [id]);
    return { ok: false, error: '验证码已过期，请重新获取' };
  }
  if (Number(row.attempts) >= CAPTCHA_MAX_ATTEMPTS) {
    await exec('DELETE FROM zw_captcha WHERE id = ?', [id]);
    return { ok: false, error: '验证码错误次数过多，请重新获取' };
  }
  if (!constantEqual(digest('captcha', answer), String(row.answer_hash))) {
    await exec('UPDATE zw_captcha SET attempts = attempts + 1 WHERE id = ?', [id]);
    return { ok: false, error: '图形验证码不正确' };
  }
  await exec('DELETE FROM zw_captcha WHERE id = ?', [id]);
  return { ok: true };
}

export interface CodeResult extends Verdict {
  code?: string;
  /** smtp 表示本次验证码已真实发出（含自托管直投），demo 表示本次未能送达 */
  mode?: 'smtp' | 'demo';
  deliveryError?: string;
  retryAfter?: number;
}

/** 发送邮箱验证码：先校验图形验证码，再做冷却 / 频次限制，最后发信或进入演示模式 */
export async function requestEmailCode(input: {
  email: string; purpose: 'register' | 'reset' | 'stepup';
  ip: string; captchaId?: unknown; captchaAnswer?: unknown;
}): Promise<CodeResult> {
  const cap = await checkCaptcha({
    id: input.captchaId, answer: input.captchaAnswer,
    scene: `code:${input.purpose}`, ip: input.ip,
  });
  if (!cap.ok) return { ok: false, error: cap.error };

  const emailLc = input.email.trim().toLowerCase().slice(0, 191);
  const now = Date.now();
  const recent = await query<RowDataPacket>(
    `SELECT created_at FROM zw_email_codes
     WHERE email_lc = ? AND purpose = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1`,
    [emailLc, input.purpose, sqlTimeFromMs(now - CODE_COOLDOWN_MS)],
  );
  if (recent.length) return { ok: false, error: '发送太频繁，请 3 分钟后再试', retryAfter: 180 };

  const hourAgo = sqlTimeFromMs(now - 3_600_000);
  const sent = await query<RowDataPacket>(
    'SELECT COUNT(*) AS n FROM zw_email_codes WHERE ip = ? AND created_at >= ?',
    [input.ip.slice(0, 64), hourAgo],
  );
  // 直连模式按全站共享上限，可信反代下发才按单 IP 上限
  const mailLimit = input.ip === DIRECT_IP ? GLOBAL_MAIL_LIMIT_PER_HOUR : IP_MAIL_LIMIT_PER_HOUR;
  if (Number(sent[0]?.n || 0) >= mailLimit) {
    return { ok: false, error: '当前请求验证码次数过多，请稍后再试', retryAfter: 600 };
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const id = crypto.randomUUID();
  let delivered = false;
  let deliveryError: string | undefined;
  if (mailConfigured()) {
    const err = await sendVerificationMail(emailLc, code, input.purpose);
    if (err) {
      deliveryError = err;
      deliveryFailures.set(emailLc, now);
    } else {
      delivered = true;
      deliveryFailures.delete(emailLc);
    }
  }
  await exec(
    `INSERT INTO zw_email_codes (id, email_lc, purpose, code_hash, ip, attempts, expires_at, consumed, created_at)
     VALUES (?,?,?,?,?,0,?,0,?)`,
    [id, emailLc, input.purpose, digest('otp', `${emailLc}:${input.purpose}:${code}`),
      input.ip.slice(0, 64), now + EMAIL_CODE_TTL_MS, sqlNow()],
  );
  if (randomInt(10) === 0) {
    void exec('DELETE FROM zw_email_codes WHERE expires_at < ?', [now]).catch(() => {});
  }
  return { ok: true, code, mode: delivered ? 'smtp' : 'demo', deliveryError };
}

/** 校验并消费邮箱验证码（10 分钟、5 次尝试、用途隔离） */
export async function consumeEmailCode(
  email: string, purpose: string, rawCode: unknown,
): Promise<Verdict> {
  const emailLc = email.trim().toLowerCase().slice(0, 191);
  const code = String(rawCode ?? '').replace(/\D/g, '').slice(0, 6);
  if (code.length !== 6) return { ok: false, error: '请输入 6 位邮箱验证码' };
  const rows = await query<RowDataPacket>(
    `SELECT id, code_hash, attempts, expires_at, consumed FROM zw_email_codes
     WHERE email_lc = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1`,
    [emailLc, purpose],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: '请先获取邮箱验证码' };
  if (Number(row.consumed) === 1) return { ok: false, error: '验证码已使用，请重新获取' };
  if (Number(row.expires_at) <= Date.now()) return { ok: false, error: '验证码已过期，请重新获取' };
  if (Number(row.attempts) >= CODE_MAX_ATTEMPTS) {
    await exec('UPDATE zw_email_codes SET consumed = 1 WHERE id = ?', [row.id]);
    return { ok: false, error: '验证码错误次数过多，请重新获取' };
  }
  if (!constantEqual(digest('otp', `${emailLc}:${purpose}:${code}`), String(row.code_hash))) {
    await exec('UPDATE zw_email_codes SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    return { ok: false, error: '邮箱验证码不正确' };
  }
  await exec('UPDATE zw_email_codes SET consumed = 1 WHERE id = ?', [row.id]);
  return { ok: true };
}

function sqlTimeFromMs(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 23);
}

/** 密码策略：只在注册与重置时强制，历史账号仍可登录 */
export function passwordPolicy(pw: unknown): string | null {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 64) return '密码长度须为 8–64 位';
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return '密码须同时包含字母和数字';
  if (WEAK_PASSWORDS.has(pw.toLowerCase())) return '密码过于常见，请换一个';
  if (/^(.)\1+$/.test(pw)) return '密码不能全部是同一个字符';
  return null;
}

export function guardSubjects(account: string, ip: string): string[] {
  const subjects = [`acct:${account.trim().toLowerCase().slice(0, 180)}`];
  // 直连模式所有请求共享同一个 IP 标识，若把它当成真实 IP 去锁定，
  // 攻击者连续失败几次就能把全站用户一起锁住（反而变成 DoS）。
  // 此时只保留账号维度，站点级兜底交给 guard.ts 的全局限流桶。
  if (ip && ip !== DIRECT_IP && ip !== 'local') subjects.push(`ip:${ip.slice(0, 64)}`);
  return subjects;
}

/** 账号或 IP 任一处于锁定期就拒绝认证 */
export async function guardState(subjects: string[]): Promise<{ locked: boolean; retryAfter: number }> {
  const rows = await query<RowDataPacket>(
    'SELECT MAX(locked_until) AS until FROM zw_auth_guard WHERE subject IN (?)', [subjects],
  );
  const until = Number(rows[0]?.until || 0);
  const rest = until - Date.now();
  return rest > 0
    ? { locked: true, retryAfter: Math.ceil(rest / 1000) }
    : { locked: false, retryAfter: 0 };
}

/** 记录一次失败；达到阈值后按指数退避延长锁定，最长 30 分钟 */
export async function guardFailure(subjects: string[]): Promise<void> {
  for (const s of subjects) {
    await exec(
      `INSERT INTO zw_auth_guard (subject, kind, failures, locked_until, updated_at)
       VALUES (?,?,1,0,?)
       ON DUPLICATE KEY UPDATE failures = failures + 1, updated_at = VALUES(updated_at)`,
      [s, s.startsWith('ip:') ? 'ip' : 'account', sqlNow()],
    );
    const rows = await query<RowDataPacket>(
      'SELECT failures, locked_until FROM zw_auth_guard WHERE subject = ?', [s],
    );
    const failures = Number(rows[0]?.failures || 0);
    const threshold = s.startsWith('ip:') ? IP_LOCK_THRESHOLD : LOCK_THRESHOLD;
    if (failures >= threshold) {
      const extra = failures - threshold;
      const lockMs = Math.min(MAX_LOCK_MS, BASE_LOCK_MS * (2 ** Math.min(extra, 6)));
      await exec(
        'UPDATE zw_auth_guard SET locked_until = ? WHERE subject = ?',
        [Date.now() + lockMs, s],
      );
    }
  }
}

/** 成功认证只清除账号维度的计数；IP 维度保留，避免一次成功登录就替攻击者「洗白」 */
export async function guardSuccess(subjects: string[]): Promise<void> {
  const accounts = subjects.filter(s => !s.startsWith('ip:'));
  if (accounts.length) await exec('DELETE FROM zw_auth_guard WHERE subject IN (?)', [accounts]);
}

export async function auditAuth(input: {
  action: string; subject: string; ip: string; ua?: string;
  ok: boolean; reason?: string;
}): Promise<void> {
  try {
    await exec(
      `INSERT INTO zw_auth_audit (action, subject, ip, user_agent, ok, reason, created_at)
       VALUES (?,?,?,?,?,?,?)`,
      [input.action.slice(0, 32), input.subject.slice(0, 191), input.ip.slice(0, 64),
        (input.ua || '').slice(0, 255), input.ok ? 1 : 0,
        (input.reason || '').slice(0, 128), sqlNow()],
    );
    if (randomInt(50) === 0) {
      void exec('DELETE FROM zw_auth_audit WHERE created_at < ?', [sqlTimeFromMs(Date.now() - 30 * 86400_000)]).catch(() => {});
    }
  } catch { /* 审计失败不阻塞认证主流程 */ }
}

/** CSRF：有 Origin/Referer 时必须与请求 Host 同源（浏览器跨站提交会被拦下） */
export function sameOrigin(req: Request): boolean {
  const source = req.headers.get('origin') || req.headers.get('referer');
  if (!source) return true; // curl / 同源 GET 不带该头
  try {
    const from = new URL(source).host.toLowerCase();
    // 只认实际 Host：x-forwarded-host 由客户端随意伪造，采信它会让跨站请求「自证同源」
    const host = String(req.headers.get('host') || '').toLowerCase();
    return !!host && from === host;
  } catch { return false; }
}

/**
 * 是否允许回显验证码明文：只认**独立的自检令牌**，与管理看板令牌完全分离。
 * ADMIN_TOKEN 会出现在浏览器 / 运维请求 / 纯 HTTP 链路里，若继续复用它回显真实 OTP，
 * 一旦泄露就能配合「找回密码」接管任意账号。E2E_PEEK_TOKEN 只在本地自检脚本中使用，
 * 且真实邮箱一律不回显（见 email-code/route.ts），泄露面与后果都大幅收敛。
 */
export function peekAllowed(req: Request): boolean {
  const secret = process.env.E2E_PEEK_TOKEN || '';
  const given = req.headers.get('x-zw-peek-token') || '';
  return !!secret && !!given && constantEqual(given, secret);
}

/** 蜜罐：正常表单不会提交的隐藏字段，机器人填了就静默拒绝 */
export function honeyFilled(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function requestMeta(req: Request): { ip: string; ua: string } {
  return { ip: clientIp(req), ua: req.headers.get('user-agent') || '' };
}

/** 邮箱验证码是否为注册的必填项：发信通道开启即强制，off 时由图形验证码兜底 */
export function emailCodeRequired(): boolean { return mailConfigured(); }

export async function authSecurityStatus(): Promise<{
  captchaRequired: boolean;
  captchaTtlSeconds: number;
  emailCodeRequired: boolean;
  emailCodeMode: 'smtp' | 'demo';
  /** 真实发信通道：标准中继 / 自托管 MX 直投 / 已关闭 */
  mailTransport: 'smtp' | 'direct' | 'off';
  passwordRule: string;
  lockThreshold: number;
  audit: { total: number; failed24h: number; activeLocks: number };
  tables: string[];
}> {
  const [audit] = await query<RowDataPacket>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(ok = 0 AND created_at >= ?), 0) AS failed
     FROM zw_auth_audit`,
    [sqlTimeFromMs(Date.now() - 86_400_000)],
  );
  const [locks] = await query<RowDataPacket>(
    'SELECT COUNT(*) AS n FROM zw_auth_guard WHERE locked_until > ?', [Date.now()],
  );
  return {
    captchaRequired: true,
    captchaTtlSeconds: CAPTCHA_TTL_MS / 1000,
    emailCodeRequired: emailCodeRequired(),
    emailCodeMode: mailConfigured() ? 'smtp' : 'demo',
    mailTransport: mailMode(),
    passwordRule: '8–64 位，须同时包含字母和数字，拒绝常见弱口令',
    lockThreshold: LOCK_THRESHOLD,
    audit: {
      total: Number(audit?.total || 0),
      failed24h: Number(audit?.failed || 0),
      activeLocks: Number(locks?.n || 0),
    },
    tables: ['zw_captcha', 'zw_email_codes', 'zw_auth_guard', 'zw_auth_audit'],
  };
}
