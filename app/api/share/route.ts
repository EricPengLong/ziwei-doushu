/**
 * POST /api/share —— 生成本地公开短链（免登录），落 MySQL zw_shares
 * GET  /api/share?token=xxx —— 读取分享内容，供 /s/[token] 兜底
 * DELETE /api/share?token=xxx —— 删除自己的分享
 *
 * 登录云同步账号后，创建时自动关联 cloud_user_id，
 * 其他设备登录同一账号也能在「我的数据」里看到并删除这张卡。
 */
import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { createShare, getShare, listShares, deleteShare } from '@/lib/server/shares';
import { dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'share:get', 120);
  if (blocked) return blocked;
  const token = new URL(req.url).searchParams.get('token') || '';
  const { ctx, resVisitor } = await requestContext();
  try {
    // 不带 token 时返回当前访客/云账号自己的分享列表，供「我的数据」管理
    if (!token) {
      return attachVisitor(
        NextResponse.json({ shares: await listShares(ctx.owner, ctx.cloud?.id) }), resVisitor,
      );
    }
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(token)) {
      return NextResponse.json({ error: '分享码不合法' }, { status: 400 });
    }
    const row = await getShare(token);
    if (!row) return NextResponse.json({ error: '分享不存在或已过期' }, { status: 404 });
    return NextResponse.json({ share: row });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'share:delete', 30);
  if (blocked) return blocked;
  const token = new URL(req.url).searchParams.get('token') || '';
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(token)) {
    return NextResponse.json({ error: '分享码不合法' }, { status: 400 });
  }
  const { ctx } = await requestContext();
  try {
    const ok = await deleteShare(token, ctx.owner, ctx.cloud?.id);
    return NextResponse.json({ deleted: ok }, { status: ok ? 200 : 404 });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const { ctx, resVisitor } = await requestContext();
  const blocked = await rateLimitOrResponse(req, 'share:post', 30);
  if (blocked) return blocked;
  const parsed = await parseBody<{
    title?: string; chartKey?: string; kind?: string; snapshot?: Record<string, unknown>;
  }>(req, 120_000);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  const snapshot = parsed.body.snapshot;
  if (!snapshot || typeof snapshot !== 'object') {
    return NextResponse.json({ error: '缺少分享内容' }, { status: 400 });
  }
  try {
    const row = await createShare({
      owner: ctx.owner,
      title: String(parsed.body.title || '我的紫微命盘'),
      chartKey: String(parsed.body.chartKey || ''),
      kind: String(parsed.body.kind || 'chart'),
      snapshot,
      cloudUserId: ctx.cloud?.id ?? null,
      ownerName: ctx.cloud?.name || ctx.cloud?.email || null,
    });
    // 局域网 / 端口映射 / 反代访问时用真实请求来源生成链接。
    // 注意：Next 服务端的 req.url 常按容器内部监听地址构造（如 localhost:3000），
    // 对外端口不同时必须以 Host / X-Forwarded-Host 为准，否则短链会指向内部端口。
    const host = req.headers.get('x-forwarded-host')
      || req.headers.get('host')
      || new URL(req.url).host;
    const proto = req.headers.get('x-forwarded-proto') || 'http';
    const origin = `${proto}://${host}`;
    const res = NextResponse.json({
      token: row.token,
      url: `${origin}/s/${row.token}`,
      share: row,
    });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
