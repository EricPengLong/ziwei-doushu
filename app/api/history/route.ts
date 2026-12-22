import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import { addHistory, listHistory, removeHistory, readHistory, findUser, publicUser, patchHistory } from '@/lib/server/store';
import { makeKey } from '@/lib/dataset/reader';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { recordApi } from '@/lib/server/stats';
import { dbError } from '@/lib/server/mysql';
import type { BirthInfo } from '@/lib/ziwei/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SaveBody {
  birth?: BirthInfo;
  name?: string;
  label?: string;
}

function validBirth(b: unknown): b is BirthInfo {
  if (!b || typeof b !== 'object') return false;
  const x = b as Record<string, unknown>;
  return Number.isInteger(x.year) && Number.isInteger(x.month) && Number.isInteger(x.day)
    && Number.isInteger(x.hour) && (x.gender === 'male' || x.gender === 'female');
}

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'history:get', 120);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  try {
    const row = ctx.uid ? publicUser(await findUser(ctx.uid)) : null;
    const user = row && ctx.viaCloud && ctx.cloud
      ? { ...row, username: ctx.cloud.name?.trim() || ctx.cloud.email.split('@')[0] || row.username }
      : row;
    const res = NextResponse.json({ items: await listHistory(ctx.owner, 60), user });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'history', 60);
  if (blocked) return blocked;
  const parsed = await parseBody<SaveBody>(req, 8192);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  if (!validBirth(parsed.body.birth)) {
    return NextResponse.json({ error: '出生信息不完整' }, { status: 400 });
  }
  const { ctx, resVisitor } = await requestContext();
  const birth = parsed.body.birth;
  try {
    const row = await addHistory(ctx.owner, {
      name: String(parsed.body.name || '').slice(0, 40) || '未命名命盘',
      label: String(parsed.body.label || '').slice(0, 80) || `${birth.year}-${birth.month}-${birth.day}`,
      birth,
      key: makeKey(birth),
    });
    await recordApi('history', ctx.owner, true);
    const res = NextResponse.json({ item: row });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

/** PATCH —— 更新档案备注 / 标签 / 收藏 */
export async function PATCH(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'history', 60);
  if (blocked) return blocked;
  const parsed = await parseBody<{
    id?: string; note?: string; tags?: string[]; favorite?: boolean;
  }>(req, 8192);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { ctx, resVisitor } = await requestContext();
  const { id = '', note, tags, favorite } = parsed.body;
  if (!id) return NextResponse.json({ error: '缺少 id' }, { status: 400 });
  try {
    const row = await patchHistory(ctx.owner, id, { note, tags, favorite });
    await recordApi('history', ctx.owner, !!row);
    return attachVisitor(
      NextResponse.json({ item: row }, { status: row ? 200 : 404 }),
      resVisitor,
    );
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'history', 60);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  const u = new URL(req.url);
  const id = u.searchParams.get('id');
  const all = u.searchParams.get('all') === '1';

  try {
    if (all) {
      const db = await readHistory();
      const mine = db.items.filter(i => i.owner === ctx.owner);
      for (const item of mine) await removeHistory(ctx.owner, item.id);
      return attachVisitor(NextResponse.json({ removed: mine.length }), resVisitor);
    }
    if (!id) return NextResponse.json({ error: '缺少 id' }, { status: 400 });
    const removed = await removeHistory(ctx.owner, id);
    return attachVisitor(
      NextResponse.json({ removed }, removed ? {} : { status: 404 }),
      resVisitor,
    );
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
