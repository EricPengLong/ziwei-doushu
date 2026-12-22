'use client';

/**
 * 命盘页 —— 本地完整版
 *
 * 排盘内核来自开源仓库；在此基础上补齐了线上商业版的功能：
 * 13 维断语库（本地数据集）、AI 流式解读、命盘档案、分享卡片、
 * 命盘历史、账户/会员（本地演示）与服务端防护。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import BirthForm from '@/components/BirthForm';
import ChartBoard from '@/components/ChartBoard';
import ChartSidebar from '@/components/ChartSidebar';
import ThemeToggle from '@/components/ThemeToggle';
import ShareModal from '@/components/ShareModal';
import AccountModal from '@/components/AccountModal';
import AccountMenu, { type LocalUser } from '@/components/AccountMenu';
import CloudSyncModal, { type Mode as CloudMode } from '@/components/CloudSyncModal';
import { SITE_URL } from '@/lib/site';
import { useVault } from '@/components/VaultProvider';
import { generateChart } from '@/lib/ziwei/algorithm';
import { HOUR_NAMES } from '@/lib/dataset/meta';
import { SCHOOL_PARAM_KEYS } from '@/lib/ziwei/school-config';
import { chartKeyOf, shortId, type VaultChart } from '@/lib/vault/types';
import type { BirthInfo, ZiweiChart, Palace } from '@/lib/ziwei/types';

const toolButton: React.CSSProperties = {
  padding: '6px 13px', cursor: 'pointer', fontSize: 12.5,
  border: '1px solid var(--bdr-med)', borderRadius: 8,
  background: 'var(--bg-card)', color: 'var(--tx-2)',
  whiteSpace: 'nowrap',
};

function shareBirth(b: BirthInfo) {
  const o = b.origInput;
  const clockHour = o ? o.clockHour : (b.hour === 0 ? 23 : b.hour * 2 - 1);
  const clockMinute = o ? o.clockMinute : 0;
  return {
    year: String(o?.year ?? b.year),
    month: String(o?.month ?? b.month),
    day: String(o?.day ?? b.day),
    hour: String(clockHour),
    minute: String(clockMinute),
    gender: b.gender,
    city: b.city,
  };
}

export default function ChartPage() {
  const [chart, setChart] = useState<ZiweiChart | null>(null);
  const [selectedPalace, setSelectedPalace] = useState<Palace | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountTab, setAccountTab] = useState<'account' | 'history' | 'member'>('account');
  const [user, setUser] = useState<LocalUser | null>(null);
  // 用构建期常量做 SSR 初值，挂载后再换成真实访问来源，避免水合不一致
  const [shareUrl, setShareUrl] = useState(`${SITE_URL}/chart`);
  const [cloudOpen, setCloudOpen] = useState(false);
  // 注册主入口打开云同步弹窗时直接停在「注册新账号」；「☁ 云同步」按钮仍停在登录页
  const [cloudInitialMode, setCloudInitialMode] = useState<CloudMode>('login');
  const { vault, ready, update } = useVault();
  const restoredRef = useRef(false);

  useEffect(() => {
    setShareUrl(`${window.location.origin}/chart`);
    // /api/auth 在云账号登录时会返回一个「影子本机身份」供会员中心使用；
    // 这里只收真正的本机账号会话，否则顶部菜单会误报「同时已登录本机账号」。
    fetch('/api/auth').then(r => r.json())
      .then(j => setUser(j.accountType === 'cloud' ? null : (j.user || null)))
      .catch(() => {});
  }, []);

  // 刷新后自动回到上一次看的命盘：优先读数据库里的完整盘面快照，
  // 没有快照（或数据库不可达）时再用 Vault 里的出生信息本地重算。
  useEffect(() => {
    if (!ready || chart || restoredRef.current) return;
    restoredRef.current = true;
    const wanted = new URLSearchParams(window.location.search).get('k');
    const fallback = () => {
      const row = wanted
        ? vault.charts[wanted]
        : (vault.lastChartKey ? vault.charts[vault.lastChartKey] : undefined);
      if (row?.birth) {
        try { setChart(generateChart(row.birth)); } catch { /* 脏数据忽略 */ }
      }
    };
    void (async () => {
      try {
        const r = await fetch(`/api/chart${wanted ? `?k=${encodeURIComponent(wanted)}` : ''}`);
        if (r.ok) {
          const j = await r.json();
          if (j?.snapshot?.chart?.palaces) {
            setChart(j.snapshot.chart as ZiweiChart);
            return;
          }
        }
      } catch { /* 数据库不可用时回退到本地重算 */ }
      fallback();
    })();
  }, [ready, chart, vault.charts, vault.lastChartKey]);

  const saveHistory = useCallback((info: BirthInfo) => {
    void fetch('/api/history', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        birth: info,
        name: info.name || `${info.year}年${info.month}月${info.day}日 ${HOUR_NAMES[info.hour] || ''}时`,
        label: `${info.year}-${info.month}-${info.day}`,
      }),
    }).catch(() => {});
  }, []);

  const startChart = useCallback((info: BirthInfo, fromRestore = false) => {
    const nextChart = generateChart(info);
    setChart(nextChart);
    setSelectedPalace(null);
    const key = chartKeyOf(info);
    const now = new Date().toISOString();

    // 完整盘面写入 MySQL，刷新 / 重启容器后直接读回，不必重新计算
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const school: Record<string, string> = {};
      for (const p of SCHOOL_PARAM_KEYS) { const v = sp.get(p); if (v) school[p] = v; }
      void fetch('/api/chart', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, birth: info, chart: nextChart, school }),
      }).catch(() => {});
    }
    update(v => {
      const prev = v.charts[key];
      const row: VaultChart = {
        key,
        name: info.name || `${info.year}年${info.month}月${info.day}日`,
        label: `${info.year}-${info.month}-${info.day}`,
        birth: info,
        note: prev?.note,
        tags: prev?.tags || [],
        favorite: prev?.favorite || false,
        messages: prev?.messages || [],
        fortunes: prev?.fortunes || [],
        lastOpenedAt: now,
        updatedAt: now,
      };
      const events = fromRestore ? v.events : [{
        id: shortId(), kind: 'chart' as const, chartKey: key,
        title: `起盘 · ${row.name}`, detail: row.label, at: now,
      }, ...v.events].slice(0, 300);
      return { ...v, charts: { ...v.charts, [key]: row }, lastChartKey: key, events };
    });
    if (!fromRestore) saveHistory(info);
  }, [saveHistory, update]);

  const openAccount = (tab: 'account' | 'history' | 'member') => {
    setAccountTab(tab);
    setAccountOpen(true);
  };

  const openCloud = (mode: CloudMode) => {
    setCloudInitialMode(mode);
    setCloudOpen(true);
  };
  // 云同步弹窗底部保留本机账号（用户名 + 密码）的次级入口，不删除旧注册方式
  const switchToLocal = () => {
    setCloudOpen(false);
    openAccount('account');
  };

  // ── 未起盘：出生信息表单 ──
  if (!chart) {
    return (
      <main style={{ maxWidth: 720, margin: '0 auto', padding: '48px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <button type="button" style={toolButton} onClick={() => openAccount('history')}>◷ 命盘档案</button>
          <button type="button" style={toolButton} onClick={() => openAccount('member')}>✦ 会员中心</button>
          <Link href="/mine" style={{ ...toolButton, textDecoration: 'none' }}>◈ 我的档案</Link>
          <button type="button" style={{ ...toolButton, borderColor: 'var(--ac)', color: 'var(--ac)' }}
            onClick={() => openCloud('login')}>☁ 云同步</button>
          <a href="/admin" style={{ ...toolButton, textDecoration: 'none' }}>▦ 运营看板</a>
          <AccountMenu localUser={user} onLocalUserChange={setUser}
            onRegister={() => openCloud('register')}
            onAccount={() => openAccount('account')}
            onCloud={() => openCloud('login')} compact />
          <ThemeToggle compact />
        </div>
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8, color: 'var(--tx-0)' }}>紫微斗数排盘</h1>
        <p style={{ color: 'var(--tx-2)', marginBottom: 32, fontSize: 14, lineHeight: 1.8 }}>
          输入出生年月日时，本地排盘引擎即时生成命盘，并提供 13 维断语、AI 解读、分享卡片与命盘历史。
          <br />
          <span style={{ color: 'var(--tx-3)', fontSize: 12.5 }}>
            本地完整版 · 排盘引擎开放源码，解读数据来自 CC BY 4.0 的 v4.0 数据集。
          </span>
        </p>
        <BirthForm onSubmit={startChart} />
        <AccountModal open={accountOpen} onClose={() => setAccountOpen(false)}
          onRestore={startChart} onUserChange={setUser} initialTab={accountTab} />
        <CloudSyncModal open={cloudOpen} onClose={() => setCloudOpen(false)}
          initialMode={cloudInitialMode} onSwitchToLocal={switchToLocal} />
      </main>
    );
  }

  // ── 已起盘：命盘 + 工作区 ──
  return (
    <main style={{ maxWidth: 1280, margin: '0 auto', padding: '24px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={toolButton}
            onClick={() => { setChart(null); setSelectedPalace(null); }}>← 重新起盘</button>
          <button type="button" style={toolButton} onClick={() => openAccount('history')}>◷ 命盘档案</button>
          <button type="button" style={toolButton} onClick={() => openAccount('member')}>✦ 会员中心</button>
          <Link href="/mine" style={{ ...toolButton, textDecoration: 'none' }}>◈ 我的档案</Link>
          <button type="button" style={{ ...toolButton, borderColor: 'var(--ac)', color: 'var(--ac)' }}
            onClick={() => openCloud('login')}>☁ 云同步</button>
          <a href="/admin" style={{ ...toolButton, textDecoration: 'none' }}>▦ 运营看板</a>
          <button type="button" style={toolButton} onClick={() => setShareOpen(true)}>✦ 分享卡片</button>
          <AccountMenu localUser={user} onLocalUserChange={setUser}
            onRegister={() => openCloud('register')}
            onAccount={() => openAccount('account')}
            onCloud={() => openCloud('login')} compact />
        </div>
        <ThemeToggle />
      </div>

      <div
        className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]"
        style={{ gap: 20, marginTop: 16, alignItems: 'start' }}
      >
        <ChartBoard chart={chart} onPalaceSelect={setSelectedPalace} />
        <ChartSidebar chart={chart} selectedPalace={selectedPalace}
          onShare={() => setShareOpen(true)} onUpgrade={() => openAccount('member')} />
      </div>

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        shareUrl={shareUrl}
        chart={chart}
        birth={shareBirth(chart.birthInfo)}
        highlight={chart.birthInfo.name}
      />
      <AccountModal open={accountOpen} onClose={() => setAccountOpen(false)}
        onRestore={startChart} onUserChange={setUser} initialTab={accountTab} />
      <CloudSyncModal open={cloudOpen} onClose={() => setCloudOpen(false)}
        initialMode={cloudInitialMode} onSwitchToLocal={switchToLocal} />
    </main>
  );
}
