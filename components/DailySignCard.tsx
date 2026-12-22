'use client';

/** 每日一签 + 连续打卡：每天一次，攒积分换解锁额度，形成回访习惯。 */
import { useMemo } from 'react';
import { useVault } from './VaultProvider';
import { dailySign } from '@/lib/ziwei/play';
import { todayKey as vaultTodayKey, shortId as vaultShortId } from '@/lib/vault/types';

export default function DailySignCard({ chartKey }: { chartKey?: string }) {
  const { vault, update } = useVault();
  const day = vaultTodayKey();
  const sign = useMemo(() => dailySign(chartKey || vault.lastChartKey || 'guest', day), [chartKey, vault.lastChartKey, day]);
  const checked = vault.lastCheckin === day;
  const checkedCount = vault.events.filter(e => e.kind === 'checkin').length;

  const checkin = () => {
    if (checked) return;
    const yesterday = vaultTodayKey(new Date(Date.now() - 86400_000));
    const streak = vault.lastCheckin === yesterday ? (vault.streak || 0) + 1 : 1;
    update(v => ({
      ...v,
      points: (v.points || 0) + 10,
      streak,
      lastCheckin: day,
      events: [{
        id: vaultShortId(), kind: 'checkin' as const, title: `每日签到 · 连续 ${streak} 天`,
        detail: `今日一签：${sign.yi}`, day, at: new Date().toISOString(),
        payload: { score: sign.score, color: sign.color },
      }, ...v.events].slice(0, 300),
    }));
  };

  return (
    <div style={{
      borderRadius: 14, padding: 18, background: 'var(--bg-card)',
      border: '1px solid var(--bdr)', display: 'flex', flexDirection: 'column', gap: 12,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 14, color: 'var(--tx-0)' }}>☀ 今日一签</strong>
        <span style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>
          {day} · 能量 {sign.score}
        </span>
      </div>

      <p style={{ fontSize: 13, color: 'var(--tx-1)', lineHeight: 1.8, margin: 0 }}>
        「{sign.omen}」
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        <div style={{ padding: '10px 12px', borderRadius: 9, background: 'var(--bg-1)', fontSize: 12 }}>
          <div style={{ color: 'var(--tx-3)', marginBottom: 4 }}>宜</div>
          <div style={{ color: 'var(--tx-0)' }}>{sign.yi}</div>
        </div>
        <div style={{ padding: '10px 12px', borderRadius: 9, background: 'var(--bg-1)', fontSize: 12 }}>
          <div style={{ color: 'var(--tx-3)', marginBottom: 4 }}>忌</div>
          <div style={{ color: 'var(--tx-0)' }}>{sign.ji}</div>
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>
        幸运色 · {sign.color}　｜　连续 {vault.streak || 0} 天　｜　累计 {checkedCount} 次　｜　{vault.points || 0} 积分
      </div>

      <button type="button" onClick={checkin} disabled={checked} style={{
        padding: '10px 16px', borderRadius: 9, fontSize: 13, fontWeight: 600,
        cursor: checked ? 'default' : 'pointer',
        border: `1px solid ${checked ? 'var(--bdr)' : 'var(--ac)'}`,
        background: checked ? 'var(--bg-1)' : 'var(--ac)',
        color: checked ? 'var(--tx-3)' : '#fff',
      }}>
        {checked ? '✓ 今日已签到' : '签到 +10 积分'}
      </button>
      <p style={{ fontSize: 11, color: 'var(--tx-3)', margin: 0, lineHeight: 1.6 }}>
        积分可用于兑换深度解读额度（会员中心）。每日一签为娱乐向内容，按命盘与日期确定性生成。
      </p>
    </div>
  );
}
