/**
 * GET  /api/vault —— 读取当前访客/账号的完整资产库（刷新后恢复会话）
 * POST /api/vault —— 保存整体资产库（客户端为权威快照，服务端做校验与裁剪）
 *
 * 身份沿用 requestContext：登录用户 u:<uid>，匿名访客 v:<vid>。
 * 存储：MySQL zhiwei.zw_local_vault。
 */
import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { getVault, putVault, sanitizeVault } from '@/lib/server/vault';
import { dbError } from '@/lib/server/mysql';
import type { Vault } from '@/lib/vault/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { ctx, resVisitor } = await requestContext();
  const blocked = await rateLimitOrResponse(req, 'vault:get', 120);
  if (blocked) return blocked;
  try {
    const res = NextResponse.json({ vault: await getVault(ctx.owner), owner: ctx.owner });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const { ctx, resVisitor } = await requestContext();
  const blocked = await rateLimitOrResponse(req, 'vault:post', 120);
  if (blocked) return blocked;
  const parsed = await parseBody<{ vault?: Vault }>(req, 2_000_000);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const incoming = sanitizeVault(parsed.body?.vault);
  if (!incoming) {
    return NextResponse.json({ error: '资产数据格式不正确' }, { status: 400 });
  }
  try {
    const saved = await putVault(ctx.owner, incoming);
    const res = NextResponse.json({ ok: true, vault: saved });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
