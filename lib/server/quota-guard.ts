/**
 * AI 类接口的统一权益闸门：识别身份 → 检查每日配额 → 记账
 *
 * 与 guard.ts 的「每分钟限流」互补：限流防瞬时刷，配额管每日总量。
 * 身份统一走 requestContext，因此云同步账号登录后会员额度与每日用量
 * 也按账号（而非匿名访客编号）计算，跨设备一致。
 * 免费与会员额度见 lib/server/stats.ts 的 QUOTAS。
 */
import { NextResponse } from 'next/server';
import { requestContext } from './context';
import { resolveMember } from './entitlement';
import { checkQuota, recordApi, QUOTAS, type UsageScope } from './stats';

export type AiScope = 'interpret' | 'heming' | 'fortune';

export interface GateResult {
  blocked: NextResponse | null;
  owner: string;
  member: boolean;
  uid: string | null;
  record: (ok?: boolean) => Promise<void>;
}

export async function gate(scope: AiScope): Promise<GateResult> {
  // 必须走统一身份：云同步账号登录后由 zw_cloud_bindings 得到 uid，
  // 否则 AI 解读 / 合盘 / 流年会被当成匿名访客——会员权益失效、配额不随账号走。
  // 首次匿名请求可能生成一个尚未写回的 vid，但页面加载时的 /api/auth 等接口
  // 会写回 visitor cookie；登录用户的 owner 是稳定的 u:<uid>，不受影响。
  const { ctx } = await requestContext();
  const { uid, owner } = ctx;
  const member = await resolveMember(owner, uid);
  const q = await checkQuota(owner, scope as UsageScope, member);
  const record = (ok = true) => recordApi(scope as UsageScope, owner, ok);

  if (!q.ok) {
    return {
      blocked: NextResponse.json({
        error: q.anonymous
          ? `今日站点试用额度（${q.limit} 次）已用完，登录账号后即可继续使用`
          : `今日「${q.label}」${member ? '会员' : '免费'}额度 ${q.limit} 次已用完${member ? '' : `，开通会员可提升至 ${QUOTAS[scope].member} 次`}`,
        quota: q,
        upgrade: !member && !q.anonymous,
      }, { status: 429 }),
      owner, member, uid, record,
    };
  }
  return { blocked: null, owner, member, uid, record };
}
