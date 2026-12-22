/**
 * GET/POST /api/orders —— 本地模拟收银台
 *
 * GET  → 套餐列表 + 当前权益 + 我的订单
 * POST → { action: 'create'|'pay'|'cancel', plan?, orderId? }
 *
 * 全部为本地演示：订单与会员权益记录落在 MySQL zhiwei.zw_orders / zw_users，
 * 不调用任何第三方支付，不产生真实扣费与发票。
 */
import { NextResponse } from 'next/server';
import { requestContext, attachVisitor } from '@/lib/server/context';
import {
  findUser, publicUser, listOrders, createOrder, payOrder, cancelOrder,
} from '@/lib/server/store';
import { PLANS } from '@/lib/server/plans';
import { rateLimitOrResponse, parseBody } from '@/lib/server/guard';
import { checkQuota, recordApi } from '@/lib/server/stats';
import { entitlementFor, freshEntitlementFromUser, resolveMember } from '@/lib/server/entitlement';
import { dbError } from '@/lib/server/mysql';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface OrderBody {
  action?: 'create' | 'pay' | 'cancel';
  plan?: string;
  orderId?: string;
}

export async function GET(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'orders:get', 120);
  if (blocked) return blocked;
  const { ctx, resVisitor } = await requestContext();
  try {
    const row = ctx.uid ? publicUser(await findUser(ctx.uid)) : null;
    // 云账号的影子身份只在库里用于归属，对外一律展示云昵称
    const user = row && ctx.viaCloud && ctx.cloud
      ? { ...row, username: ctx.cloud.name?.trim() || ctx.cloud.email.split('@')[0] || row.username }
      : row;
    const res = NextResponse.json({
      plans: PLANS,
      user,
      entitlement: await entitlementFor(ctx.owner, ctx.uid),
      orders: ctx.uid ? await listOrders(ctx.uid) : [],
      payMode: 'demo',
      note: '模拟收银台：下单与支付只在 MySQL zhiwei 库记账，不产生真实扣费',
    });
    return attachVisitor(res, resVisitor);
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}

export async function POST(req: Request) {
  const blocked = await rateLimitOrResponse(req, 'orders', 20);
  if (blocked) return blocked;
  const parsed = await parseBody<OrderBody>(req, 4096);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { ctx, resVisitor } = await requestContext();

  if (!ctx.uid) return NextResponse.json({ error: '请先登录后再下单' }, { status: 401 });
  const quota = await checkQuota(ctx.owner, 'orders', await resolveMember(ctx.owner, ctx.uid));
  if (!quota.ok) {
    return NextResponse.json({ error: '今日订单操作次数已达上限' }, { status: 429 });
  }

  const { action, plan, orderId = '' } = parsed.body;
  const reply = (data: Record<string, unknown>, status = 200) => {
    void recordApi('orders', ctx.owner, status < 400);
    return attachVisitor(NextResponse.json(data, { status }), resVisitor);
  };

  try {
    switch (action) {
      case 'create': {
        const r = await createOrder(ctx.uid, plan);
        if (!r.ok) return reply({ error: r.error }, 400);
        return reply({ order: r.order, hint: '订单已创建，点击「模拟支付」即可开通权益' });
      }
      case 'pay': {
        if (!orderId) return reply({ error: '缺少订单号' }, 400);
        const r = await payOrder(ctx.uid, orderId);
        if (!r.ok) return reply({ error: r.error }, 400);
        return reply({
          order: r.order, user: r.user, orders: await listOrders(ctx.uid),
          entitlement: await freshEntitlementFromUser(ctx.uid),
        });
      }
      case 'cancel': {
        if (!orderId) return reply({ error: '缺少订单号' }, 400);
        const ok = await cancelOrder(ctx.uid, orderId);
        return reply({ cancelled: ok, orders: await listOrders(ctx.uid) }, ok ? 200 : 404);
      }
      default:
        return reply({ error: '未知操作' }, 400);
    }
  } catch (e) {
    return NextResponse.json({ error: dbError(e) }, { status: 503 });
  }
}
