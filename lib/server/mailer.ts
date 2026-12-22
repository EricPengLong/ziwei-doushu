/**
 * 邮箱验证码发送
 *
 * 三种通道（优先级从高到低）：
 *  1. smtp   —— 配置了 SMTP_HOST 时走标准中继（QQ / 163 / Gmail / Resend 等），送达率最高；
 *  2. direct —— 默认。服务器自己查收件方 MX、直连 25 端口投递，不需要注册任何第三方账号，
 *               也不需要用户提供邮箱授权码。出站 25 端口可用时即可真实发信；
 *  3. off    —— MAIL_TRANSPORT=off 时关闭发信，退回演示模式（明文只对管理员自检可见）。
 *
 * 发信失败不会阻塞用户：auth-security 会降级为演示模式并记入审计日志。
 */
import { resolveMx, Resolver } from 'node:dns/promises';
import nodemailer from 'nodemailer';

export type MailMode = 'smtp' | 'direct' | 'off';

export interface MailConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
  secure: boolean;
}

export function mailMode(): MailMode {
  const v = (process.env.MAIL_TRANSPORT || '').trim().toLowerCase();
  if (v === 'off') return 'off';
  // 只要填了 SMTP_HOST 就自动优先走标准中继（送达率最高），无需再改 MAIL_TRANSPORT。
  // 排查中继故障时可用 MAIL_FORCE_DIRECT=1 临时强制回退到直投。
  if ((process.env.SMTP_HOST || '').trim() && process.env.MAIL_FORCE_DIRECT !== '1') return 'smtp';
  return 'direct'; // 零配置默认值：自托管直投
}

export function mailConfig(): MailConfig | null {
  const host = (process.env.SMTP_HOST || '').trim();
  if (!host) return null;
  const port = Number(process.env.SMTP_PORT || (host.includes('smtp.') ? 465 : 587)) || 587;
  return {
    host,
    port,
    user: process.env.SMTP_USER || undefined,
    pass: process.env.SMTP_PASS || undefined,
    // QQ / 163 / Gmail 等中继要求发件人是登录账号本身，否则会 553/501 拒发；
    // 所以中继模式下默认用 SMTP_USER，站点自有域名只用于直投。
    from: (process.env.SMTP_FROM || process.env.SMTP_USER || process.env.MAIL_FROM || 'no-reply@pltoo.cn').trim(),
    secure: process.env.SMTP_SECURE === '1' || port === 465,
  };
}

/** 发件人地址：直投时用站点自有域名，配了 SMTP 则用服务商要求的已验证发件人 */
export function mailFrom(): string {
  if (mailMode() === 'smtp') {
    return (process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@pltoo.cn').trim();
  }
  return (process.env.MAIL_FROM || process.env.SMTP_FROM || 'no-reply@pltoo.cn').trim();
}

/** 是否处于「会真实发信」的状态。off 时为演示模式。 */
export function mailConfigured(): boolean { return mailMode() !== 'off'; }

const PURPOSE_LABEL: Record<string, string> = {
  register: '注册新账号',
  reset: '重置密码',
  stepup: '登录安全验证',
};

function message(to: string, code: string, purpose: string, from: string) {
  const label = PURPOSE_LABEL[purpose] || '身份验证';
  const text = [
    `你正在进行「${label}」操作。`,
    '',
    `验证码：${code}`,
    '',
    '10 分钟内有效，最多可尝试 5 次。若非本人操作，请忽略此邮件，并尽快修改账号密码。',
    '本邮件由自托管的紫微命盘站点发出，请勿回复。',
  ].join('\n');
  return {
    from: `"紫微命盘" <${from}>`,
    to,
    subject: `【紫微命盘】${label}验证码 ${code}`,
    text,
    html: `<div style="font-family:system-ui,'Microsoft YaHei',sans-serif;line-height:1.9;color:#222">
      <p>你正在进行「<strong>${label}</strong>」操作。</p>
      <p style="font-size:26px;letter-spacing:6px;font-weight:700;margin:18px 0">${code}</p>
      <p>10 分钟内有效，最多可尝试 5 次。若非本人操作，请忽略此邮件，并尽快修改账号密码。</p>
      <p style="color:#888;font-size:12px">本邮件由自托管的紫微命盘站点发出，请勿回复。</p>
    </div>`,
  };
}

function shortError(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 160);
}

/** 查收件方 MX 并逐个尝试直投，不需要任何第三方中继账号 */
async function sendDirect(mail: ReturnType<typeof message>, to: string): Promise<string | null> {
  const domain = to.split('@')[1] || '';
  let records: { exchange: string; priority: number }[] = [];
  try { records = await resolveMx(domain); } catch { /* 继续尝试备用 DNS */ }
  if (!records.length) {
    // Windows / 部分家用路由会把 DNS 指向 IPv6 链路本地地址，MX 查询会 ECONNREFUSED，
    // 换公共 DNS 重试一次，避免把「解析不了」误判成「邮箱不存在」。
    try {
      const fallback = new Resolver();
      fallback.setServers(['223.5.5.5', '119.29.29.29']);
      records = await fallback.resolveMx(domain);
    } catch { /* 下面统一处理 */ }
  }
  if (!records.length) return `邮箱域名 ${domain} 没有邮件服务器记录（MX），无法投递`;
  const hosts = records.sort((a, b) => a.priority - b.priority).map((r) => r.exchange).slice(0, 3);
  let last = '';
  for (const host of hosts) {
    const transport = nodemailer.createTransport({
      host,
      port: 25,
      secure: false,
      requireTLS: false,
      name: (process.env.MAIL_HELO || 'www.pltoo.cn').trim(),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      tls: { rejectUnauthorized: false },
    });
    try {
      await transport.sendMail(mail);
      transport.close();
      return null;
    } catch (e) {
      last = shortError(e);
    } finally {
      transport.close();
    }
  }
  return `邮件投递失败（${domain}）：${last}`;
}

/** 返回 null 表示发送成功；否则返回中文错误 */
export async function sendVerificationMail(
  to: string, code: string, purpose: string,
): Promise<string | null> {
  const mode = mailMode();
  if (mode === 'off') return '邮件服务已关闭（MAIL_TRANSPORT=off）';
  const from = mode === 'smtp' ? (mailConfig()?.from || mailFrom()) : mailFrom();
  const mail = message(to, code, purpose, from);
  try {
    if (mode === 'smtp') {
      const cfg = mailConfig();
      if (!cfg) return 'SMTP_HOST 配置无效';
      const transport = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        auth: cfg.user ? { user: cfg.user, pass: cfg.pass || '' } : undefined,
        requireTLS: !cfg.secure,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 12000,
      });
      await transport.sendMail(mail);
      transport.close();
      return null;
    }
    return await sendDirect(mail, to);
  } catch (e) {
    return `邮件发送失败：${shortError(e)}`;
  }
}
