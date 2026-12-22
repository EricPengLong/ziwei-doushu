/**
 * GET    /api/cloud/share?token=xxx —— 公开读取分享卡（无需登录，/s/[token] 用）
 * GET    /api/cloud/share —— 列出当前云账号创建的分享
 * POST   /api/cloud/share —— 把本机生成的短链挂到云账号（幂等 upsert）
 * DELETE /api/cloud/share?token=xxx —— 删除自己账号下的分享
 *
 * 与 /api/share 共用 MySQL zhiwei.zw_shares 一张表，任何设备都能打开同一个链接。
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { currentCloudSession } from '@/lib/server/cloud-auth';
import {
  getShare, upsertCloudShare, attachCloudShare, listCloudShares, deleteCloudShare, type ShareRow,
} from '@/lib/server/shares';
import { dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function publicRecord(r: ShareRow) {
  return {
    token: r.token,
    title: r.title,
    chart_key: r.chart_key,
    kind: r.kind,
    snapshot: r.snapshot,
    owner_name: r.owner_name ?? null,
    created_at: r.created_at,
  };
}

const noSession = () => NextResponse.json({ error: '请先登录云同步账号' }, { status: 401 });

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:share:get', 120);
  if (blocked) return blocked;
  const token = new URL(req.url).searchParams.get('token') || '';
  if (token && !/^[A-Za-z0-9_-]{4,32}$/.test(token)) {
    return NextResponse.json({ error: '分享码不合法' }, { status: 400 });
  }
  try {
    if (token) {
      const row = await getShare(token);
      if (!row) return NextResponse.json({ share: null }, { status: 404 });
      return NextResponse.json({ share: publicRecord(row) });
    }
    const user = await currentCloudSession();
    if (!user) return noSession();
    return NextResponse.json({ shares: (await listCloudShares(user.id)).map(publicRecord) });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:share:post', 30);
  if (blocked) return blocked;
  const parsed = await parseBody<{
    token?: string; title?: string; chartKey?: string; kind?: string;
    snapshot?: Record<string, unknown>;
  }>(req, 120_000);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const token = String(parsed.body.token || '');
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(token)) {
    return NextResponse.json({ error: '分享码不合法' }, { status: 400 });
  }
  try {
    const user = await currentCloudSession();
    if (!user) return noSession();
    // token 允许客户端指定（跨设备幂等同步需要），但绝不能借 upsert
    // 把别人已公开的分享卡挂到自己名下、篡改内容或随后删除它。
    const existing = await getShare(token);
    if (existing?.cloud_user_id && existing.cloud_user_id !== user.id) {
      return NextResponse.json({ error: '该分享码已被其他账号使用' }, { status: 409 });
    }
    const ownerName = String(user.name || user.email || '').slice(0, 64);
    // 匿名创建的分享首次挂载到云账号时，显式补上归属（upsert 不再覆盖归属字段）
    if (existing && !existing.cloud_user_id) {
      await attachCloudShare(token, user.id, ownerName);
    }
    await upsertCloudShare({
      token,
      cloudUserId: user.id,
      ownerName,
      title: String(parsed.body.title || '我的紫微命盘').slice(0, 120),
      chartKey: String(parsed.body.chartKey || '').slice(0, 64),
      kind: String(parsed.body.kind || 'chart').slice(0, 24),
      snapshot: parsed.body.snapshot || {},
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:share:delete', 30);
  if (blocked) return blocked;
  const token = new URL(req.url).searchParams.get('token') || '';
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(token)) {
    return NextResponse.json({ error: '分享码不合法' }, { status: 400 });
  }
  try {
    const user = await currentCloudSession();
    if (!user) return noSession();
    const ok = await deleteCloudShare(token, user.id);
    return NextResponse.json({ deleted: ok }, { status: ok ? 200 : 404 });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
