/**
 * Vault 回归：
 *  1. 日期必须按站点固定时区计算 —— Docker 容器常为 UTC、浏览器多为 UTC+8，
 *     用本地 getFullYear/getDate 会让 SSR 与 CSR 算出不同的「今天」，
 *     既触发 React #418 水合错误，也会让签到记到错误的日期。
 *  2. mergeVault 必须幂等 —— 本地与云端双向同步会反复合并同一批数据，
 *     事件不能重复累加、档案不能被旧版本覆盖。
 */
import {
  todayKey, siteYear, formatWhen, mergeVault, emptyVault, SITE_TZ,
  entitlementActive, type VaultEntitlement,
} from '../../lib/vault/types';
import { dailySign } from '../../lib/ziwei/play';

function assert(cond: unknown, msg: string) {
  if (!cond) { console.error(`✗ ${msg}`); process.exit(1); }
}

// 2026-11-07 17:30 UTC == 2026-11-08 01:30 北京时间：跨日边界必须按站点时区
const crossing = new Date('2026-11-07T17:30:00.000Z');
assert(todayKey(crossing) === '2026-11-08', 'UTC 傍晚的跨日边界应按 Asia/Shanghai 记为次日');
assert(todayKey(new Date('2026-11-07T10:00:00.000Z')) === '2026-11-07', '同一天的 UTC 上午不应跨日');
assert(SITE_TZ === 'Asia/Shanghai', '站点时区应固定为 Asia/Shanghai');
assert(siteYear() === Number(todayKey().slice(0, 4)), 'siteYear 应与 todayKey 的年份一致');

// 切换进程 TZ 不应改变结果（Intl 显式指定 timeZone）
const before = { day: todayKey(crossing), when: formatWhen(crossing.toISOString()) };
const originalTz = process.env.TZ;
process.env.TZ = 'America/New_York';
const after = { day: todayKey(crossing), when: formatWhen(crossing.toISOString()) };
process.env.TZ = originalTz;
assert(before.day === after.day, '切换进程时区不应改变 todayKey 结果');
assert(before.when === after.when, '切换进程时区不应改变 formatWhen 结果');
assert(formatWhen('') === '' && formatWhen('not-a-date') === '', '非法/空时间应返回空串而非抛错');

// 每日一签确定性：同一盘同一天恒定，跨天会变
const a = dailySign('1990-03-08-02-female', '2026-11-08');
const b = dailySign('1990-03-08-02-female', '2026-11-08');
const c = dailySign('1990-03-08-02-female', '2026-11-09');
assert(JSON.stringify(a) === JSON.stringify(b), '同一命盘同一天的签文必须一致');
assert(a.omen !== c.omen || a.score !== c.score, '换一天签文应更新');

// 合并幂等：事件按 id 去重，档案取 updatedAt 较新者，积分取较大值
const base = emptyVault();
const event = { id: 'ev-1', kind: 'checkin' as const, title: '签到', at: '2026-11-08T00:00:00.000Z' };
const older = {
  ...base,
  points: 10,
  events: [event],
  charts: {
    'k1': {
      key: 'k1', name: '旧', label: '旧', birth: {} as never,
      messages: [], fortunes: [], lastOpenedAt: '', updatedAt: '2026-11-01T00:00:00.000Z',
    },
  },
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const newer = {
  ...base,
  points: 30,
  events: [event, { ...event, id: 'ev-2', title: '分享' }],
  charts: {
    'k1': {
      key: 'k1', name: '新', label: '新', birth: {} as never,
      messages: [], fortunes: [], lastOpenedAt: '', updatedAt: '2026-11-08T00:00:00.000Z',
    },
  },
  updatedAt: '2026-11-08T00:00:00.000Z',
};
const m1 = mergeVault(older, newer);
const m2 = mergeVault(m1, newer);
assert(m1.events.length === 2, '事件应按 id 去重');
assert(m2.events.length === 2, '重复合并同一份云端数据不应累加事件');
assert(m1.charts.k1.name === '新', '冲突时应取 updatedAt 较新的档案');
assert(m2.charts.k1.name === '新', '再次合并不应被旧档案覆盖');
assert(m1.points === 30 && m2.points === 30, '积分应取较大值');

// 会员权益快照：随 Vault 一起跨设备合并，旧快照不能覆盖新状态，过期即失效
const free: VaultEntitlement = {
  active: false, plan: null, expireAt: null, updatedAt: '2026-11-01T00:00:00.000Z',
};
const paid: VaultEntitlement = {
  active: true, plan: 'month', expireAt: null, updatedAt: '2026-11-08T00:00:00.000Z',
};
assert(mergeVault({ ...base, entitlement: free }, { ...base, entitlement: paid }).entitlement?.active === true,
  '会员权益应随 Vault 从云端合并到本机');
assert(mergeVault({ ...base, entitlement: paid }, { ...base, entitlement: free }).entitlement?.active === true,
  '较旧的免费快照不应覆盖较新的会员快照');
const revoked: VaultEntitlement = { ...free, updatedAt: '2026-11-09T00:00:00.000Z' };
assert(mergeVault({ ...base, entitlement: paid }, { ...base, entitlement: revoked }).entitlement?.active === false,
  '较新的降级快照应能撤销会员权益');
assert(entitlementActive(paid) === true, '永久套餐应判定为有效');
assert(entitlementActive({ ...paid, expireAt: '2020-01-01T00:00:00.000Z' }) === false, '过期权益应失效');
assert(entitlementActive(undefined) === false, '无快照时应按免费处理');

console.log('✓ Vault 时区一致性、云同步幂等合并与会员权益跨设备回归全部通过');
