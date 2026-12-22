/**
 * GET/POST/DELETE /api/chart —— 排盘结果快照（MySQL zhiwei.zw_chart_snapshots）
 *
 * 以前完整盘面只活在浏览器内存里，刷新后靠 birth 重新计算；现在每次起盘
 * 把完整盘面写库，刷新 / 重启容器 / 换浏览器标签都能直接读回同一张盘。
 * 身份一律由服务端从 cookie 解析，客户端不传 owner，读不到别人的盘。
 */
import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { query, exec, sqlNow, isoTime, dbError } from '@/lib/server/mysql';
import type { RowDataPacket } from 'mysql2/promise';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SnapshotBody {
  key?: string;
  birth?: unknown;
  chart?: unknown;
  school?: Record<string, string>;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try { return typeof raw === 'string' ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}

function toSnapshot(r: RowDataPacket) {
  return {
    key: String(r.chart_key),
    birth: parseJson(r.birth, null),
    chart: parseJson(r.chart, null),
    school: parseJson<Record<string, string> | null>(r.school, null),
    createdAt: isoTime(r.created_at),
    updatedAt: isoTime(r.updated_at),
  };
}

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'chart:get', 120);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  const key = new URL(req.url).searchParams.get('k');
  try {
    const rows = key
      ? await query<RowDataPacket>(
        'SELECT * FROM zw_chart_snapshots WHERE owner = ? AND chart_key = ?',
        [ctx.owner, key.slice(0, 64)],
      )
      : await query<RowDataPacket>(
        'SELECT * FROM zw_chart_snapshots WHERE owner = ? ORDER BY updated_at DESC LIMIT 1',
        [ctx.owner],
      );
    return attachVisitor(
      NextResponse.json(
        rows[0] ? { snapshot: toSnapshot(rows[0]) } : { snapshot: null },
        { status: rows[0] ? 200 : 404 },
      ),
      resVisitor,
    );
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'chart:post', 60);
  if (blocked) return blocked;
  const parsed = await parseBody<SnapshotBody>(req, 1_000_000);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { key, birth, chart, school } = parsed.body;
  const validKey = typeof key === 'string' && /^[\w.:-]{1,64}$/.test(key);
  const validBirth = !!birth && typeof birth === 'object'
    && Number.isInteger((birth as Record<string, unknown>).year);
  const validChart = !!chart && typeof chart === 'object'
    && Array.isArray((chart as Record<string, unknown>).palaces);
  if (!validKey || !validBirth || !validChart) {
    return NextResponse.json({ error: '排盘数据不完整（key / birth / chart.palaces）' }, { status: 400 });
  }

  const { ctx, resVisitor } = await requestContext();
  try {
    await exec(
      `INSERT INTO zw_chart_snapshots
       (owner, chart_key, birth, chart, school, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         birth = VALUES(birth), chart = VALUES(chart), school = VALUES(school),
         updated_at = VALUES(updated_at)`,
      [ctx.owner, key, JSON.stringify(birth), JSON.stringify(chart),
        school ? JSON.stringify(school) : null, sqlNow(), sqlNow()],
    );
    // 每个身份最多保留 30 张盘面，避免 LONGTEXT 无限增长
    void exec(
      `DELETE FROM zw_chart_snapshots WHERE owner = ? AND chart_key NOT IN
       (SELECT chart_key FROM (SELECT chart_key FROM zw_chart_snapshots
        WHERE owner = ? ORDER BY updated_at DESC LIMIT 30) t)`,
      [ctx.owner, ctx.owner],
    ).catch(() => {});
    return attachVisitor(NextResponse.json({ ok: true, key }), resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'chart:delete', 30);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  const key = new URL(req.url).searchParams.get('k');
  try {
    if (key) {
      await exec('DELETE FROM zw_chart_snapshots WHERE owner = ? AND chart_key = ?', [ctx.owner, key]);
    } else {
      await exec('DELETE FROM zw_chart_snapshots WHERE owner = ?', [ctx.owner]);
    }
    return attachVisitor(NextResponse.json({ ok: true }), resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
