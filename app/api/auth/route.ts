/**
 * 本机账号（用户名 + 密码）：注册 / 登录同样要求一次性图形验证码，
 * 并共用账号+IP 失败锁定、密码策略、CSRF 同源校验、蜜罐与审计日志。
 * 会员权益快照会写进 Vault，随云同步带到其他设备。
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { requestContext, attachVisitor } from '@/lib/server/context';
import {
  COOKIE, signSession, revokeSession, findUser, publicUser, registerUser,
  verifyUser, setMember, mergeVisitorHistory, listHistory,
} from '@/lib/server/store';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { QUOTAS, usageToday, recordApi } from '@/lib/server/stats';
import { entitlementFor, freshEntitlementFromUser, resolveMember } from '@/lib/server/entitlement';
import { dbError } from '@/lib/server/mysql';
import { destroySession, clearCloudCookie } from '@/lib/server/cloud-auth';
import {
  checkCaptcha, passwordPolicy, guardSubjects, guardState, guardFailure,
  guardSuccess, auditAuth, sameOrigin, honeyFilled, requestMeta,
} from '@/lib/server/auth-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AuthBody {
  action?: 'login' | 'register' | 'logout' | 'upgrade' | 'downgrade';
  username?: string;
  password?: string;
  captchaId?: string;
  captchaAnswer?: string;
  website?: string; // 蜜罐
}

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'auth:get', 240);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  const row = ctx.uid ? publicUser(await findUser(ctx.uid)) : null;
  // 云账号经懒绑定得到一个影子 uid：这里展示云账号的昵称 / 邮箱 / 真实注册时间，
  // 同时用 accountType 标明来源，前端不会把它当成「另登录了一个本机账号」。
  const user = row && ctx.viaCloud && ctx.cloud ? {
    ...row,
    username: ctx.cloud.name?.trim() || ctx.cloud.email.split('@')[0] || row.username,
    ...(ctx.cloud.createdAt ? { createdAt: ctx.cloud.createdAt } : {}),
  } : row;
  const res = NextResponse.json({
    user,
    accountType: ctx.viaCloud ? 'cloud' : row ? 'local' : 'anonymous',
    cloudAccount: ctx.viaCloud && ctx.cloud
      ? { email: ctx.cloud.email, name: ctx.cloud.name }
      : null,
    entitlement: await entitlementFor(ctx.owner, ctx.uid),
    member: await resolveMember(ctx.owner, ctx.uid),
    historyCount: (await listHistory(ctx.owner)).length,
    authMode: ctx.viaCloud
      ? '云同步账号（邮箱 + 邮箱验证码）· 会员 / 订单 / 配额已打通'
      : '用户名 + 密码 + 图形验证码 · MySQL zhiwei（收银台为模拟流程）',
    security: { captchaRequired: true, passwordRule: '8–64 位，须同时包含字母和数字' },
    usage: await usageToday(ctx.owner),
    quotas: QUOTAS,
  });
  return attachVisitor(res, resVisitor);
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'auth', 90);
  if (blocked) return blocked;
  if (!sameOrigin(req)) return NextResponse.json({ error: '请求来源不合法' }, { status: 403 });
  const parsed = await parseBody<AuthBody>(req, 4096);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { ctx, resVisitor } = await requestContext();
  const { action, username = '', password = '' } = parsed.body;
  const { ip, ua } = requestMeta(req);

  if (honeyFilled(parsed.body.website)) {
    void auditAuth({ action: 'local_honeypot', subject: username, ip, ua, ok: false, reason: '蜜罐命中' });
    return NextResponse.json({ ok: true });
  }

  const ok = async (user: ReturnType<typeof publicUser>, extra: Record<string, unknown> = {}) => {
    await recordApi('auth', ctx.owner, true);
    return attachVisitor(NextResponse.json({
      user, entitlement: await entitlementFor(ctx.owner, ctx.uid), ...extra,
    }), resVisitor);
  };

  try {
    // 已登录状态下的会员开关不需要再过人机验证；退出也不需要
    if (action !== 'logout' && action !== 'upgrade' && action !== 'downgrade') {
      if (action !== 'login' && action !== 'register') {
        return NextResponse.json({ error: '未知操作' }, { status: 400 });
      }
      const subjects = guardSubjects(username || 'anonymous', ip);
      const lock = await guardState(subjects);
      if (lock.locked) {
        void auditAuth({ action: `local_${action}`, subject: username, ip, ua, ok: false, reason: '处于锁定期' });
        return NextResponse.json(
          { error: `尝试次数过多，请 ${lock.retryAfter} 秒后再试` },
          { status: 429, headers: { 'Retry-After': String(lock.retryAfter) } },
        );
      }
      const cap = await checkCaptcha({
        id: parsed.body.captchaId, answer: parsed.body.captchaAnswer,
        scene: `local:${action}`, ip,
      });
      if (!cap.ok) {
        void auditAuth({ action: `local_${action}`, subject: username, ip, ua, ok: false, reason: cap.error });
        return NextResponse.json({ error: cap.error }, { status: 400 });
      }
      const pwError = passwordPolicy(password);
      if (pwError) return NextResponse.json({ error: pwError }, { status: 400 });
    }

    switch (action) {
      case 'register': {
        const r = await registerUser(username, password);
        if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
        const merged = await mergeVisitorHistory(ctx.vid, r.user!.id);
        // 会话固定防护：签发前撤销当前 cookie 指向的旧会话
        const jar = await cookies();
        await revokeSession(jar.get(COOKIE.session)?.value);
        const res = await ok(r.user ?? null, {
          merged, entitlement: await freshEntitlementFromUser(r.user!.id),
        });
        res.cookies.set(COOKIE.session, await signSession(r.user!.id), {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 86400,
        });
        await guardSuccess(guardSubjects(username, ip));
        void auditAuth({ action: 'local_register', subject: username, ip, ua, ok: true });
        return res;
      }
      case 'login': {
        const row = await verifyUser(username, password);
        if (!row) {
          await guardFailure(guardSubjects(username, ip));
          void auditAuth({ action: 'local_login', subject: username, ip, ua, ok: false, reason: '密码错误或账号不存在' });
          return NextResponse.json({ error: '用户名或密码不正确' }, { status: 401 });
        }
        const merged = await mergeVisitorHistory(ctx.vid, row.id);
        const jar = await cookies();
        await revokeSession(jar.get(COOKIE.session)?.value);
        const res = await ok(publicUser(row), {
          merged, entitlement: await freshEntitlementFromUser(row.id),
        });
        res.cookies.set(COOKIE.session, await signSession(row.id), {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 86400,
        });
        await guardSuccess(guardSubjects(username, ip));
        void auditAuth({ action: 'local_login', subject: username, ip, ua, ok: true });
        return res;
      }
      case 'logout': {
        const jar = await cookies();
        await revokeSession(jar.get(COOKIE.session)?.value);
        // 云账号会话会持续把影子身份「复活」，退出时必须一并销毁，
        // 否则从账户弹窗点「退出登录」后刷新又变回已登录。
        await destroySession();
        const res = await ok(null, { entitlement: null });
        res.cookies.set(COOKIE.session, '', { httpOnly: true, path: '/', maxAge: 0 });
        clearCloudCookie(res);
        void auditAuth({ action: 'local_logout', subject: username || 'session', ip, ua, ok: true });
        return res;
      }
      case 'upgrade':
      case 'downgrade': {
        if (!ctx.uid) return NextResponse.json({ error: '请先登录' }, { status: 401 });
        const user = await setMember(ctx.uid, action === 'upgrade');
        return await ok(user, {
          entitlement: await freshEntitlementFromUser(ctx.uid),
          note: action === 'upgrade'
            ? '已发放 30 天体验权益；正式套餐请在「会员中心」下单，均为模拟支付'
            : '已取消会员权益，套餐与到期记录已清空',
        });
      }
    }
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
