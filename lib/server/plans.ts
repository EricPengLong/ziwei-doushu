/**
 * 会员套餐定义（本地演示口径）
 *
 * 价格仅用于展示与模拟收银台流程，不接任何真实支付渠道。
 * days = null 表示永久权益。
 */
export type PlanKey = 'month' | 'year' | 'lifetime';

export interface Plan {
  key: PlanKey;
  title: string;
  priceCents: number;
  priceLabel: string;
  days: number | null;
  badge?: string;
  perks: string[];
}

export const PLANS: Plan[] = [
  {
    key: 'month',
    title: '月度会员',
    priceCents: 1900,
    priceLabel: '¥19',
    days: 30,
    perks: ['13 维断语全文解锁', 'AI 解读每日 60 次', '流年运势 / 合盘每日 30 次', '完整命盘报告导出'],
  },
  {
    key: 'year',
    title: '年度会员',
    priceCents: 9900,
    priceLabel: '¥99',
    days: 365,
    badge: '最划算',
    perks: ['月度会员全部权益', '全年不限次生成流年简报', '优先体验新增功能', '比月卡省 ¥129'],
  },
  {
    key: 'lifetime',
    title: '永久会员',
    priceCents: 29900,
    priceLabel: '¥299',
    days: null,
    perks: ['年度会员全部权益', '一次开通长期有效', '本地数据永久保留', '家庭多命盘档案管理'],
  },
];

export function findPlan(key: unknown): Plan | null {
  return PLANS.find(p => p.key === key) ?? null;
}

/** 按套餐天数计算到期时间；永久权益返回 null */
export function expireAtFor(plan: Plan, from = Date.now()): string | null {
  if (plan.days === null) return null;
  return new Date(from + plan.days * 86400_000).toISOString();
}
