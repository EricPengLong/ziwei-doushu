/**
 * GET /api/auth/security —— 当前验证与防攻击配置（匿名可读）
 * 带有效 x-zw-peek-token（独立自检令牌）时额外返回最近 20 条认证审计明细。
 */
import { NextResponse } from 'next/server';
import { rateLimitOrResponse } from '@/lib/server/guard';
import { authSecurityStatus, peekAllowed } from '@/lib/server/auth-security';
import { query, dbError } from '@/lib/server/mysql';
import type { RowDataPacket } from 'mysql2/promise';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'auth:security', 30);
  if (blocked) return blocked;
  try {
    const status = await authSecurityStatus();
    const detail = peekAllowed(req)
      ? await query<RowDataPacket>(
        `SELECT action, subject, ip, ok, reason, created_at FROM zw_auth_audit
         ORDER BY id DESC LIMIT 20`,
      )
      : undefined;
    return NextResponse.json({ ...status, auditRecent: detail || undefined });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
