/**
 * GET    /api/cloud/auth —— 查询当前云同步账号与数据库状态
 * POST   /api/cloud/auth —— 注册 / 登录 / 退出 / 重置密码
 * DELETE /api/cloud/auth —— 彻底注销云账号
 *
 * 验证方式（全部同源，无第三方 SDK / Origin 白名单）：
 *   · 注册 / 登录 / 重置密码：邮箱 + 密码 + 一次性图形验证码
 *   · 邮件通道开启时（默认自托管直投 / 可选标准 SMTP），注册与重置密码还必须填 6 位邮箱验证码
 *   · 防攻击：密码策略、账号+IP 失败锁定指数退避、CSRF 同源校验、蜜罐、
 *     统一错误文案、恒定时间比较、会话轮换、认证审计（见 lib/server/auth-security.ts）
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import {
  validEmail, normalizeEmail, findCloudUserByEmail, createCloudUser,
  checkCloudPassword, updateCloudPassword, issueSession, destroySession,
  currentCloudSession, setCloudCookie, clearCloudCookie,
} from '@/lib/server/cloud-auth';
import {
  checkCaptcha, consumeEmailCode, passwordPolicy, guardSubjects, guardState,
  guardFailure, guardSuccess, auditAuth, sameOrigin, honeyFilled,
  requestMeta, emailCodeRequired, deliveryFailedRecently,
} from '@/lib/server/auth-security';
import { mysqlPing, dbError, exec } from '@/lib/server/mysql';
import { removeCloudBinding } from '@/lib/server/cloud-binding';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AuthBody {
  action?: 'register' | 'login' | 'logout' | 'reset';
  email?: string;
  password?: string;
  name?: string;
  captchaId?: string;
  captchaAnswer?: string;
  emailCode?: string;
  website?: string; // 蜜罐：正常表单永远为空
}

const GENERIC_LOGIN_ERROR = '邮箱或密码不正确';

export async function GET(req: Request) {
  // 旧实现无限流且内部会遍历 22 张表逐一 COUNT(*)，是性价比最高的单请求 DoS 入口；
  // 现在补限流，并改用只做 SELECT 1 的 mysqlPing（匿名不再拿到 MySQL 指纹）。
  const blocked = await rateLimitOrResponse(req, 'cloud:auth:get', 120);
  if (blocked) return blocked;
  try {
    const [user, storage] = await Promise.all([currentCloudSession(), mysqlPing()]);
    return NextResponse.json({
      user,
      storage,
      authMode: '邮箱 + 密码 + 图形验证码 · 可选邮箱验证码 · MySQL zhiwei',
      security: {
        captchaRequired: true,
        emailCodeRequired: emailCodeRequired(),
        passwordRule: '8–64 位，须同时包含字母和数字',
      },
    });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:auth', 90);
  if (blocked) return blocked;
  if (!sameOrigin(req)) {
    return NextResponse.json({ error: '请求来源不合法' }, { status: 403 });
  }
  const parsed = await parseBody<AuthBody>(req, 4096);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const b = parsed.body;
  const action = b.action;
  const { ip, ua } = requestMeta(req);
  const email = String(b.email || '').trim();
  const password = String(b.password || '');

  // 蜜罐：机器人常见的自动填充字段，静默返回成功但不做任何事
  if (honeyFilled(b.website)) {
    void auditAuth({ action: 'cloud_honeypot', subject: email, ip, ua, ok: false, reason: '蜜罐命中' });
    return NextResponse.json({ ok: true });
  }

  try {
    if (action === 'logout') {
      await destroySession();
      void auditAuth({ action: 'cloud_logout', subject: email || 'session', ip, ua, ok: true });
      const res = NextResponse.json({ ok: true });
      clearCloudCookie(res);
      return res;
    }
    if (action !== 'register' && action !== 'login' && action !== 'reset') {
      return NextResponse.json({ error: '未知操作' }, { status: 400 });
    }

    const subjects = guardSubjects(email || 'anonymous', ip);
    const lock = await guardState(subjects);
    if (lock.locked) {
      void auditAuth({ action: `cloud_${action}`, subject: email, ip, ua, ok: false, reason: '处于锁定期' });
      return NextResponse.json(
        { error: `尝试次数过多，请 ${lock.retryAfter} 秒后再试` },
        { status: 429, headers: { 'Retry-After': String(lock.retryAfter) } },
      );
    }

    // 图形验证码是所有认证动作的第一道门，且验证通过即作废（防重放）
    const cap = await checkCaptcha({
      id: b.captchaId, answer: b.captchaAnswer, scene: `cloud:${action}`, ip,
    });
    if (!cap.ok) {
      void auditAuth({ action: `cloud_${action}`, subject: email, ip, ua, ok: false, reason: cap.error });
      return NextResponse.json({ error: cap.error }, { status: 400 });
    }

    if (!validEmail(email)) {
      return NextResponse.json({ error: '请输入正确的邮箱地址' }, { status: 400 });
    }

    switch (action) {
      case 'register': {
        const pwError = passwordPolicy(password);
        if (pwError) return NextResponse.json({ error: pwError }, { status: 400 });
        // 邮件通道可用时邮箱验证码必填；若本邮箱上一封验证码确实没发出去，
        // 临时退回图形验证码兜底，避免用户被收不到的邮件卡死（找回密码不降级）。
        const needCode = emailCodeRequired() && !deliveryFailedRecently(email);
        if (needCode || b.emailCode) {
          const code = await consumeEmailCode(email, 'register', b.emailCode);
          if (!code.ok) return NextResponse.json({ error: code.error }, { status: 400 });
        }
        if (await findCloudUserByEmail(email)) {
          void auditAuth({ action: 'cloud_register', subject: email, ip, ua, ok: false, reason: '邮箱已注册' });
          return NextResponse.json({ error: '该邮箱已注册，请直接登录' }, { status: 409 });
        }
        const user = await createCloudUser(email, password, String(b.name || '').trim() || undefined);
        await destroySession();                 // 会话固定防护：签发前先撤销旧会话
        const token = await issueSession(user.id);
        await guardSuccess(subjects);
        void auditAuth({ action: 'cloud_register', subject: email, ip, ua, ok: true });
        const res = NextResponse.json({ user, created: true });
        setCloudCookie(res, token);
        return res;
      }
      case 'login': {
        const user = await checkCloudPassword(normalizeEmail(email), password);
        if (!user) {
          await guardFailure(subjects);
          void auditAuth({ action: 'cloud_login', subject: email, ip, ua, ok: false, reason: '密码错误或账号不存在' });
          return NextResponse.json({ error: GENERIC_LOGIN_ERROR }, { status: 401 });
        }
        await destroySession();                 // 登录成功轮换会话令牌
        const token = await issueSession(user.id);
        await guardSuccess(subjects);
        void auditAuth({ action: 'cloud_login', subject: email, ip, ua, ok: true });
        const res = NextResponse.json({ user, created: false });
        setCloudCookie(res, token);
        return res;
      }
      case 'reset': {
        const pwError = passwordPolicy(password);
        if (pwError) return NextResponse.json({ error: pwError }, { status: 400 });
        const code = await consumeEmailCode(email, 'reset', b.emailCode);
        if (!code.ok) return NextResponse.json({ error: code.error }, { status: 400 });
        const done = await updateCloudPassword(email, password);
        if (!done) {
          // 不泄露账号是否存在，统一返回成功文案；审计里记录真实结果
          void auditAuth({ action: 'cloud_reset', subject: email, ip, ua, ok: false, reason: '账号不存在' });
        } else {
          await guardSuccess(subjects);
          void auditAuth({ action: 'cloud_reset', subject: email, ip, ua, ok: true });
        }
        await destroySession();
        const res = NextResponse.json({ ok: true, note: '若该邮箱已注册，密码已重置，请重新登录' });
        clearCloudCookie(res);
        return res;
      }
    }
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

/** 彻底注销云账号：级联删除会话 / 云端资产，并清除其公开分享 */
export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:auth:delete', 5);
  if (blocked) return blocked;
  if (!sameOrigin(req)) return NextResponse.json({ error: '请求来源不合法' }, { status: 403 });
  try {
    const user = await currentCloudSession();
    if (!user) return NextResponse.json({ error: '请先登录云同步账号' }, { status: 401 });
    const { ip, ua } = requestMeta(req);
    await exec('DELETE FROM zw_shares WHERE cloud_user_id = ?', [user.id]);
    // 一并清掉懒绑定生成的影子本机账号及其订单 / 历史，不留孤儿数据
    await removeCloudBinding(user.id);
    await exec('DELETE FROM zw_cloud_users WHERE id = ?', [user.id]);
    void auditAuth({ action: 'cloud_delete', subject: user.email, ip, ua, ok: true });
    const res = NextResponse.json({ ok: true, note: '账号及其云端数据已删除' });
    clearCloudCookie(res);
    return res;
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
