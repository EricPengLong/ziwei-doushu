/**
 * GET    /api/cloud/vault —— 拉取当前云账号的完整资产库
 * POST   /api/cloud/vault —— 推送本机资产库；服务端按 mergeVault 幂等合并后落库
 * DELETE /api/cloud/vault —— 清空该账号的云端资产行
 *
 * 云会话由 httpOnly cookie 校验，客户端不传 user_id，无法读写他人数据。
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { currentCloudSession } from '@/lib/server/cloud-auth';
import { readCloudVault, writeCloudVault, clearCloudVault } from '@/lib/server/cloud-vault';
import { sanitizeVault } from '@/lib/server/vault';
import { mergeVault } from '@/lib/vault/types';
import { dbError } from '@/lib/server/mysql';
import type { Vault } from '@/lib/vault/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noSession = () => NextResponse.json({ error: '请先登录云同步账号' }, { status: 401 });

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:vault:get', 120);
  if (blocked) return blocked;
  try {
    const user = await currentCloudSession();
    if (!user) return noSession();
    return NextResponse.json({ vault: await readCloudVault(user.id), user });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:vault:post', 120);
  if (blocked) return blocked;
  try {
    // 先过身份闸门，未登录的请求不必解析/校验大包体
    const user = await currentCloudSession();
    if (!user) return noSession();
    const parsed = await parseBody<{ vault?: Vault }>(req, 2_000_000);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
    const incoming = sanitizeVault(parsed.body?.vault);
    if (!incoming) return NextResponse.json({ error: '资产数据格式不正确' }, { status: 400 });
    // 服务端再合并一次：即使两个设备几乎同时推送，也不会用旧快照盖掉新档案。
    const remote = await readCloudVault(user.id);
    const merged = mergeVault(remote, incoming);
    await writeCloudVault(user.id, merged);
    return NextResponse.json({ ok: true, vault: merged });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'cloud:vault:delete', 10);
  if (blocked) return blocked;
  try {
    const user = await currentCloudSession();
    if (!user) return noSession();
    await clearCloudVault(user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
