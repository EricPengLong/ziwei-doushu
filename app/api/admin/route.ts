/**
 * GET /api/admin —— 本地运营看板数据
 *
 * 账户 / 历史 / 订单来自 MySQL zhiwei 库，调用统计仍为本地按天计数。
 * 必须配置 ADMIN_TOKEN，且只接受 x-admin-token 请求头：
 * 未配置时一律拒绝（不能默认公开），令牌不放在 URL 里以免进日志 / Referer / 浏览器历史。
 */
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { rateLimitOrResponse } from '@/lib/server/guard';
import { readUsers, readHistory, readOrders } from '@/lib/server/store';
import { availableYears } from '@/lib/dataset/reader';
import { recentDays, todayTotals, QUOTAS, type UsageScope } from '@/lib/server/stats';
import { PLANS } from '@/lib/server/plans';
import { mysqlStatus, dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  // 看板返回全量用户 / 订单 / 流水，即使鉴权也要限速，避免被无限拖库
  const blocked = await rateLimitOrResponse(req, 'admin:get', 30);
  if (blocked) return blocked;

  const token = process.env.ADMIN_TOKEN;
  if (!token) {
    return NextResponse.json(
      { error: '运营看板未启用：请先在 .env.local 配置 ADMIN_TOKEN 并重建容器' },
      { status: 503 },
    );
  }
  const supplied = req.headers.get('x-admin-token') || '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(token);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json({ error: '看板鉴权失败' }, { status: 401 });
  }

  try {
    const [udb, hdb, odb, storage] = await Promise.all([
      readUsers(), readHistory(), readOrders(), mysqlStatus(),
    ]);
    const users = udb.users;
    const history = hdb.items;
    const orders = odb.orders;
    const paid = orders.filter(o => o.status === 'paid');
    const today = await todayTotals();
    const series = await recentDays(7);
    const years = availableYears();

    const byScope = (Object.keys(QUOTAS) as UsageScope[]).map(k => ({
      key: k,
      label: QUOTAS[k].label,
      today: today.scopes[k] || 0,
      free: QUOTAS[k].free,
      member: QUOTAS[k].member,
    })).sort((a, b) => b.today - a.today);

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      mode: '自托管 · 用户与云同步数据来自 MySQL zhiwei 库',
      storage,
      cards: {
        users: users.length,
        members: users.filter(u => u.member && (!u.memberExpireAt || Date.parse(u.memberExpireAt) > Date.now())).length,
        charts: history.length,
        favorites: history.filter(h => h.favorite).length,
        orders: orders.length,
        paidOrders: paid.length,
        revenueCents: paid.reduce((n, o) => n + o.amountCents, 0),
        todayCalls: today.total,
        datasetYears: years.length,
        datasetRange: years.length ? `${years[0]}–${years.at(-1)}` : '未下载',
      },
      byScope,
      series,
      plans: PLANS.map(p => ({
        key: p.key, title: p.title,
        count: paid.filter(o => o.plan === p.key).length,
      })),
      recentOrders: orders.slice(-8).reverse().map(o => ({
        id: o.id, title: o.title, amountCents: o.amountCents,
        status: o.status, createdAt: o.createdAt,
      })),
      recentUsers: users.slice(-8).reverse().map(u => ({
        username: u.username,
        member: !!u.member && (!u.memberExpireAt || Date.parse(u.memberExpireAt) > Date.now()),
        createdAt: u.createdAt,
      })),
    });
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
