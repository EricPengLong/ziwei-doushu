/**
 * POST /api/auth/email-code —— 发送 6 位邮箱验证码（注册 / 重置密码 / 登录二次验证）
 *
 * 必须先通过对应场景的图形验证码，才有资格触发发信，防止邮件轰炸。
 * 默认由服务器自托管直投真实发信，配置 SMTP_* 后走标准中继，
 * MAIL_TRANSPORT=off 才进入演示模式；明文验证码只对「持有独立自检令牌 + .test 保留域名」
 * 的自检请求可见，真实邮箱一律不回显（见下方 SELF_TEST_EMAIL）。
 * 发送失败仍会生成 OTP 并标记该邮箱，注册环节据此回退到图形验证码兜底。
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { requestEmailCode, peekAllowed, requestMeta, auditAuth } from '@/lib/server/auth-security';
import { validEmail } from '@/lib/server/cloud-auth';
import { dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Body {
  email?: string;
  purpose?: string;
  captchaId?: string;
  captchaAnswer?: string;
  website?: string; // 蜜罐
}

const PURPOSES = new Set(['register', 'reset', 'stepup']);
/**
 * RFC 2606 保留测试域名（.test / .invalid / .localhost）：这类地址永远不可能真实投递，
 * 只用于端到端自检。生产发信模式下，只有这些地址才允许回显验证码明文；
 * 真实邮箱（包括临时邮箱服务）一律不回显，否则「自检令牌 + 找回密码」会变成任意改密后门。
 */
const SELF_TEST_EMAIL = /@[\w.-]+\.(test|invalid|localhost)$/i;

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'auth:email-code', 20);
  if (blocked) return blocked;
  const parsed = await parseBody<Body>(req, 4096);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { email = '', purpose = 'register', captchaId, captchaAnswer, website } = parsed.body;
  const { ip, ua } = requestMeta(req);

  if (website) return NextResponse.json({ ok: true, mode: 'demo', expiresIn: 600 }); // 蜜罐静默
  if (!validEmail(email)) return NextResponse.json({ error: '请输入正确的邮箱地址' }, { status: 400 });
  if (!PURPOSES.has(purpose)) return NextResponse.json({ error: '验证码用途不正确' }, { status: 400 });

  try {
    // requestEmailCode 内部会消费图形验证码；先在这里做一次同源校验
    const origin = req.headers.get('origin') || req.headers.get('referer');
    if (origin) {
      const from = new URL(origin).host.toLowerCase();
      // 与 proxy.ts / auth-security.sameOrigin 保持一致：只认真实 Host，
      // 采信客户端可伪造的 x-forwarded-host 会让跨站请求「自证同源」。
      const host = String(req.headers.get('host') || '').toLowerCase();
      if (from !== host) {
        void auditAuth({ action: 'email_code', subject: email, ip, ua, ok: false, reason: '跨站来源被拒绝' });
        return NextResponse.json({ error: '请求来源不合法' }, { status: 403 });
      }
    }
    const r = await requestEmailCode({
      email, purpose: purpose as 'register' | 'reset' | 'stepup',
      ip, captchaId, captchaAnswer,
    });
    if (!r.ok) {
      void auditAuth({ action: 'email_code', subject: email, ip, ua, ok: false, reason: r.error });
      return NextResponse.json(
        { error: r.error, retryAfter: r.retryAfter },
        { status: r.retryAfter ? 429 : 400 },
      );
    }
    void auditAuth({
      action: 'email_code', subject: email, ip, ua, ok: !r.deliveryError,
      reason: `mode=${r.mode}${r.deliveryError ? ` | ${r.deliveryError.slice(0, 120)}` : ''}`,
    });
    return NextResponse.json({
      ok: true,
      mode: r.mode,
      expiresIn: 600,
      message: r.mode === 'smtp'
        ? '验证码已发送到邮箱，10 分钟内有效'
        : r.deliveryError
          ? '邮件暂时未能送达。注册可继续用图形验证码完成；找回密码请稍后重试。'
          : '演示模式：邮件服务已关闭，验证码未真实发送；注册时可直接用图形验证码完成',
      // 保留「投递失败」这个状态位供前端决定是否允许重试 / 倒计时，
      // 但绝不把 MX / DNS / SMTP 内部错误原文回显给客户端。
      ...(r.deliveryError ? { deliveryError: '邮件投递失败' } : {}),
      ...(peekAllowed(req) && SELF_TEST_EMAIL.test(email) ? { devCode: r.code } : {}),
    });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
