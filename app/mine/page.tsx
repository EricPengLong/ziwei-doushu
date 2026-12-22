'use client';

/**
 * 「我的命盘」档案中心：跨设备云同步状态、每日签到、成就徽章、
 * 缘分 PK、全部命盘档案与可回看的行为时间轴。
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useVault } from '@/components/VaultProvider';
import CloudSyncModal, { type Mode as CloudMode } from '@/components/CloudSyncModal';
import AccountMenu from '@/components/AccountMenu';
import DataManager from '@/components/DataManager';
import DailySignCard from '@/components/DailySignCard';
import CompatCard from '@/components/CompatCard';
import ThemeToggle from '@/components/ThemeToggle';
import { badges } from '@/lib/ziwei/play';
import { formatWhen, type VaultEventKind } from '@/lib/vault/types';

const KIND: Record<VaultEventKind, { icon: string; label: string }> = {
  chart: { icon: '◈', label: '起盘' },
  ai: { icon: '✦', label: 'AI 解读' },
  fortune: { icon: '◷', label: '流年简报' },
  checkin: { icon: '☀', label: '每日签到' },
  share: { icon: '↗', label: '公开分享' },
  compat: { icon: '♥', label: '缘分 PK' },
  feedback: { icon: '✓', label: '解读反馈' },
};

const tool: React.CSSProperties = {
  padding: '6px 13px', cursor: 'pointer', fontSize: 12.5, textDecoration: 'none',
  border: '1px solid var(--bdr-med)', borderRadius: 8,
  background: 'var(--bg-card)', color: 'var(--tx-2)', whiteSpace: 'nowrap',
};

export default function MinePage() {
  const { vault, ready, cloudUser, syncState, lastSyncAt } = useVault();
  const [cloudOpen, setCloudOpen] = useState(false);
  const [cloudInitialMode, setCloudInitialMode] = useState<CloudMode>('login');
  // 只登录本机账号时也属于「已登录」，不能在这里提示「登录后即可…」
  const [localName, setLocalName] = useState<string | null>(null);
  const openCloud = (mode: CloudMode) => { setCloudInitialMode(mode); setCloudOpen(true); };

  useEffect(() => {
    fetch('/api/auth').then(r => r.json()).then(j => {
      setLocalName(j.accountType === 'cloud' ? null : (j.user?.username || null));
    }).catch(() => {});
  }, [cloudUser]);
  const charts = Object.values(vault.charts).sort((a, b) => (b.lastOpenedAt || '').localeCompare(a.lastOpenedAt || ''));
  const list = badges(vault);
  const last = vault.lastChartKey ? vault.charts[vault.lastChartKey] : undefined;

  /**
   * /mine 会被 Next 静态预渲染。每日一签按「当天」生成，若把它写进构建期 HTML，
   * 到了第二天服务端文本仍是构建当天、客户端却是新的一天，必然触发水合不一致。
   * 所以先渲染与服务端完全一致的骨架，等本地档案恢复完成（ready）再渲染真实内容。
   */
  if (!ready) {
    return (
      <main style={{ maxWidth: 1080, margin: '0 auto', padding: '24px 16px 64px' }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--tx-0)', margin: 0 }}>我的命盘档案</h1>
        <p style={{ fontSize: 12.5, color: 'var(--tx-3)', marginTop: 8 }}>正在恢复档案…</p>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 1080, margin: '0 auto', padding: '24px 16px 64px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--tx-0)', margin: 0 }}>我的命盘档案</h1>
          <p style={{ fontSize: 12.5, color: 'var(--tx-3)', margin: '6px 0 0' }}>
            所有命盘、对话、流年简报与足迹都保存在这里，刷新和重启容器都不会丢。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Link href="/chart" style={tool}>← 去排盘</Link>
          <Link href="/admin" style={tool}>▦ 运营看板</Link>
          <button type="button" style={{ ...tool, borderColor: 'var(--ac)', color: 'var(--ac)' }}
            onClick={() => openCloud('login')}>☁ 云同步</button>
          <AccountMenu onRegister={() => openCloud('register')}
            onCloud={() => openCloud('login')} compact />
          <ThemeToggle compact />
        </div>
      </div>

      {/* 云同步状态 */}
      <div style={{
        display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap',
        padding: '12px 16px', borderRadius: 11, marginBottom: 20,
        background: 'var(--bg-card)', border: '1px solid var(--bdr)',
      }}>
        <span style={{ fontSize: 13, color: cloudUser && syncState === 'ok' ? '#3d9a6c' : 'var(--tx-1)', fontWeight: 600 }}>
          {cloudUser ? '☁ 云端已连接' : localName ? '◉ 已登录本机账号' : '◌ 本机模式'}
        </span>
        <span style={{ fontSize: 12, color: 'var(--tx-3)' }}>
          {cloudUser
            ? `账号 ${cloudUser.name || '（未设置昵称）'} · ${syncState === 'syncing' ? '同步中…' : syncState === 'error' ? '同步异常' : '已同步'}`
            : localName
              ? `本机账号 ${localName} · 档案已保存在这台机器，开启云同步后可在其他设备继续查看`
              : '登录后即可在手机、平板、其他电脑继续看这批档案'}
        </span>
        {lastSyncAt && <span style={{ fontSize: 11.5, color: 'var(--tx-3)' }}>最近同步 {formatWhen(lastSyncAt)}</span>}
        <button type="button" onClick={() => setCloudOpen(true)} style={{ ...tool, marginLeft: 'auto' }}>
          {cloudUser ? '管理同步' : '登录开启跨设备'}
        </button>
      </div>

      <div className="mine-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16, alignItems: 'start' }}>
        <DailySignCard chartKey={vault.lastChartKey} />
        <CompatCard myBirth={last?.birth} myKey={vault.lastChartKey} />

        {/* 徽章 */}
        <div style={{ borderRadius: 14, padding: 18, background: 'var(--bg-card)', border: '1px solid var(--bdr)', gridColumn: '1 / -1' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
            <strong style={{ fontSize: 14, color: 'var(--tx-0)' }}>🏅 成就徽章</strong>
            <span style={{ fontSize: 12, color: 'var(--tx-3)' }}>
              {list.filter(b => b.earned).length} / {list.length} 已解锁 · {vault.points || 0} 积分
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            {list.map(b => (
              <div key={b.id} style={{
                padding: '10px 12px', borderRadius: 10, border: '1px solid var(--bdr)',
                background: b.earned ? 'var(--bg-1)' : 'transparent',
                opacity: b.earned ? 1 : 0.45,
              }}>
                <div style={{ fontSize: 13, color: b.earned ? 'var(--ac)' : 'var(--tx-3)', fontWeight: 600 }}>
                  {b.earned ? '✦' : '○'} {b.label}
                </div>
                <div style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 4 }}>{b.desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 档案列表 */}
      <h2 style={{ fontSize: 17, color: 'var(--tx-0)', margin: '28px 0 12px' }}>
        命盘档案 <span style={{ fontSize: 12, color: 'var(--tx-3)', fontWeight: 400 }}>({charts.length})</span>
      </h2>
      {charts.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--tx-3)' }}>还没有档案，去 <Link href="/chart" style={{ color: 'var(--ac)' }}>排一张盘</Link> 吧。</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
          {charts.map(c => (
            <Link key={c.key} href={`/chart?k=${encodeURIComponent(c.key)}`} style={{
              padding: '12px 14px', borderRadius: 11, textDecoration: 'none',
              background: 'var(--bg-card)', border: '1px solid var(--bdr)',
              display: 'flex', flexDirection: 'column', gap: 6,
            }}>
              <span style={{ fontSize: 13.5, color: 'var(--tx-0)', fontWeight: 600 }}>
                {c.favorite ? '★ ' : ''}{c.name || c.label}
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--tx-3)', fontFamily: 'monospace' }}>{c.label}</span>
              <span style={{ fontSize: 11, color: 'var(--tx-3)' }}>
                {c.messages.length} 条对话 · {c.fortunes.length} 份流年 · {c.tags?.join(' / ') || '未分类'}
              </span>
              {c.note && <span style={{ fontSize: 11.5, color: 'var(--tx-2)' }}>备注：{c.note}</span>}
            </Link>
          ))}
        </div>
      )}

      {/* 时间轴 */}
      <h2 style={{ fontSize: 17, color: 'var(--tx-0)', margin: '28px 0 12px' }}>
        我的足迹 <span style={{ fontSize: 12, color: 'var(--tx-3)', fontWeight: 400 }}>({vault.events.length})</span>
      </h2>
      {vault.events.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--tx-3)' }}>起盘、解读、签到、分享都会记录在这里，随时回看。</p>
      ) : (
        <div style={{ borderLeft: '2px solid var(--bdr)', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {vault.events.slice(0, 60).map(e => {
            const k = KIND[e.kind] || KIND.chart;
            return (
              <div key={e.id} style={{ position: 'relative' }}>
                <span style={{
                  position: 'absolute', left: -25, top: 2, width: 12, height: 12, borderRadius: '50%',
                  background: 'var(--ac)', border: '2px solid var(--bg-0, var(--bg-card))',
                }} />
                <div style={{ fontSize: 12.5, color: 'var(--tx-0)' }}>
                  {k.icon} <strong>{k.label}</strong> · {e.title}
                </div>
                {e.detail && (
                  <div style={{ fontSize: 11.5, color: 'var(--tx-3)', marginTop: 3, wordBreak: 'break-all' }}>
                    {e.detail.startsWith('http')
                      ? <a href={e.detail} target="_blank" rel="noreferrer" style={{ color: 'var(--ac)' }}>{e.detail}</a>
                      : e.detail}
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 3 }}>
                  {formatWhen(e.at)}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <DataManager />

      <CloudSyncModal open={cloudOpen} onClose={() => setCloudOpen(false)}
        initialMode={cloudInitialMode} />
    </main>
  );
}
