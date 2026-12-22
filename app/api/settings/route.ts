/**
 * GET/POST/DELETE /api/settings —— 用户设置（MySQL zhiwei.zw_user_settings）
 *
 * 承载原本散落在 localStorage 的排盘流派配置与公告已读标记。
 * 按 owner（u:<uid> / v:<vid>）隔离，服务端判定身份，客户端不传 owner。
 * 纯 UI 的暗黑/亮色主题仍留在 localStorage —— 它必须在首屏渲染前同步读取，
 * 不能等一次数据库往返，否则会出现主题闪烁。
 */
import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { query, exec, sqlNow, dbError } from '@/lib/server/mysql';
import type { RowDataPacket } from 'mysql2/promise';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SettingsBody {
  schoolConfig?: Record<string, unknown> | null;
  ui?: Record<string, unknown> | null;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try { return typeof raw === 'string' && raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}

/**
 * 配置对象的规模裁剪：ui 是「按键增量合并」，匿名 owner 可以每次塞一个
 * 新键把 zw_user_settings 的 LONGTEXT 撑到无限大，也能用超深对象拖慢 JSON 解析。
 * 这里限制键数、键长、字符串长度与嵌套深度，数组同样限量。
 */
function boundedValue(v: unknown, depth = 0): unknown {
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.slice(0, 2000);
  if (depth >= 2) return null;
  if (Array.isArray(v)) return v.slice(0, 100).map(x => boundedValue(x, depth + 1));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 60)) {
      out[k.slice(0, 64)] = boundedValue(val, depth + 1);
    }
    return out;
  }
  return null;
}

function boundedObject(input: unknown): Record<string, unknown> {
  const v = boundedValue(input);
  return v && typeof v === 'object' && !Array.isArray(v)
    ? v as Record<string, unknown>
    : {};
}

async function read(owner: string): Promise<{ schoolConfig: Record<string, unknown>; ui: Record<string, unknown> }> {
  const rows = await query<RowDataPacket>(
    'SELECT school_config, ui FROM zw_user_settings WHERE owner = ?', [owner],
  );
  return {
    schoolConfig: parseJson<Record<string, unknown>>(rows[0]?.school_config, {}),
    ui: parseJson<Record<string, unknown>>(rows[0]?.ui, {}),
  };
}

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'settings:get', 120);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  try {
    return attachVisitor(NextResponse.json(await read(ctx.owner)), resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'settings:post', 60);
  if (blocked) return blocked;
  const parsed = await parseBody<SettingsBody>(req, 64_000);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { ctx, resVisitor } = await requestContext();
  try {
    const current = await read(ctx.owner);
    // ui 是「按键增量更新」：公告已读、面板开关等互不覆盖
    const schoolConfig = parsed.body.schoolConfig === undefined
      ? current.schoolConfig
      : boundedObject(parsed.body.schoolConfig);
    let ui = parsed.body.ui === undefined
      ? current.ui
      : Object.fromEntries(
          Object.entries({ ...current.ui, ...boundedObject(parsed.body.ui) }).slice(0, 120),
        );
    // 合并后再兜一道总量，避免历史数据 + 新键累积把 LONGTEXT 撑爆
    if (JSON.stringify(ui).length > 60_000) {
      ui = Object.fromEntries(Object.entries(ui).slice(0, 40));
    }
    await exec(
      `INSERT INTO zw_user_settings (owner, school_config, ui, updated_at) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE
         school_config = VALUES(school_config), ui = VALUES(ui), updated_at = VALUES(updated_at)`,
      [ctx.owner, JSON.stringify(schoolConfig), JSON.stringify(ui), sqlNow()],
    );
    return attachVisitor(NextResponse.json({ schoolConfig, ui }), resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function DELETE(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'settings:delete', 20);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  try {
    await exec('DELETE FROM zw_user_settings WHERE owner = ?', [ctx.owner]);
    return attachVisitor(NextResponse.json({ ok: true }), resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
