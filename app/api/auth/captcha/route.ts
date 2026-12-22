/**
 * GET /api/auth/captcha?scene=<场景> —— 签发一次性图形验证码
 *
 * SVG 由服务端生成，答案只以加盐哈希存 MySQL；绑定场景与 IP、2 分钟过期。
 * 明文答案只有携带有效 x-zw-peek-token 的自检请求才能拿到（供 E2E / 运维核对），
 * 普通访客（包括公网）永远拿不到，避免验证码形同虚设。
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse, clientIp } from '@/lib/server/guard';
import { newCaptcha, peekAllowed } from '@/lib/server/auth-security';
import { dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SCENES = new Set([
  'cloud:login', 'cloud:register', 'cloud:reset',
  'code:register', 'code:reset', 'code:stepup',
  'local:login', 'local:register',
]);

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'auth:captcha', 200);
  if (blocked) return blocked;
  const url = new URL(req.url);
  const scene = url.searchParams.get('scene') || 'cloud:login';
  if (!SCENES.has(scene)) {
    return NextResponse.json({ error: '验证码场景不正确' }, { status: 400 });
  }
  try {
    const c = await newCaptcha(scene, clientIp(req));
    return NextResponse.json({
      id: c.id,
      svg: c.svg,
      ttl: c.ttl,
      scene,
      // 自检专用：只有携带有效 x-zw-peek-token 的请求才回显明文（E2E / 运维核对）
      ...(peekAllowed(req) ? { devAnswer: c.answer } : {}),
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
