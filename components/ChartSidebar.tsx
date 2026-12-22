'use client';

/**
 * 排盘页右侧工作区：AI 解读 / 13 维断语 / 命盘档案
 * 三个面板常驻挂载（用 display 切换），避免切换 tab 丢失 AI 对话记录。
 */
import { useState } from 'react';
import InsightPanel from '@/components/InsightPanel';
import DuanyuPanel from '@/components/DuanyuPanel';
import FortunePanel from '@/components/FortunePanel';
import ReportExport from '@/components/ReportExport';
import { BRANCHES } from '@/lib/ziwei/constants';
import { HOUR_NAMES, makeKey } from '@/lib/dataset/meta';
import type { ZiweiChart, Palace } from '@/lib/ziwei/types';

type TabKey = 'ai' | 'duanyu' | 'fortune' | 'profile';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'ai', label: 'AI 解读' },
  { key: 'duanyu', label: '13 维断语' },
  { key: 'fortune', label: '流年运势' },
  { key: 'profile', label: '命盘档案' },
];

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', gap: 12,
      padding: '9px 0', borderBottom: '1px solid var(--bdr)', fontSize: 12.5,
    }}>
      <span style={{ color: 'var(--tx-3)', flexShrink: 0 }}>{label}</span>
      <span style={{ color: 'var(--tx-0)', textAlign: 'right', lineHeight: 1.6 }}>{value}</span>
    </div>
  );
}

function ProfilePanel({ chart, onShare, onUpgrade }: { chart: ZiweiChart; onShare?: () => void; onUpgrade?: () => void }) {
  const b = chart.birthInfo;
  const l = chart.lunarInfo;
  const ming = chart.palaces.find(p => p.branch === chart.mingGongBranch);
  const shen = chart.palaces.find(p => p.branch === chart.shenGongBranch);
  const major = (p?: Palace) => p?.stars.filter(s => s.type === 'major').map(s => s.name).join(' · ') || '空宫';
  const dx = chart.daXians?.[chart.currentDaXianIndex];
  const lunarMonth = `${l.isLeapMonth ? '闰' : ''}${Math.abs(l.lunarMonth)}月${l.lunarDay}日`;

  return (
    <div style={{
      background: 'var(--bg-card)', border: '1px solid var(--bdr)',
      borderRadius: 'var(--r-md)', padding: 16,
    }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', marginBottom: 4 }}>
        ✦ {b.name || '未命名命盘'}
      </div>
      <div style={{ fontSize: 11, color: 'var(--tx-3)', marginBottom: 12 }}>
        本命盘档案 · 由本地排盘引擎生成
      </div>
      <Row label="公历生日" value={`${b.year} 年 ${b.month} 月 ${b.day} 日`} />
      <Row label="出生时辰" value={`${HOUR_NAMES[b.hour] || b.hour}时（序号 ${b.hour}）`} />
      <Row label="性别" value={b.gender === 'male' ? '男' : '女'} />
      <Row label="农历" value={`${l.lunarYear} 年 ${lunarMonth}`} />
      {l.fourPillars && <Row label="四柱" value={l.fourPillars.join(' · ')} />}
      <Row label="命宫" value={`${BRANCHES[chart.mingGongBranch]}宫 · ${major(ming)}`} />
      <Row label="身宫" value={`${BRANCHES[chart.shenGongBranch]}宫 · ${major(shen)}`} />
      <Row label="五行局" value={chart.wuxingJuName} />
      <Row label="命主 / 身主" value={`${chart.mingZhu || '—'} / ${chart.shenZhu || '—'}`} />
      <Row label="阴阳" value={chart.yinYangGender || '—'} />
      <Row label="当前大限" value={dx ? `${dx.startAge}–${dx.endAge} 岁 · ${dx.palaceName}` : '—'} />
      <Row label="出生地" value={[b.province, b.city].filter(Boolean).join(' · ') || '未填写'} />
      <Row label="数据集键" value={<code style={{ fontSize: 11 }}>{makeKey(b)}</code>} />
      {b.origInput && (
        <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.7, marginTop: 12 }}>
          已按子时换日 / 真太阳时口径归到 {b.year}-{b.month}-{b.day}；
          原始输入 {b.origInput.year}-{b.origInput.month}-{b.origInput.day} {String(b.origInput.clockHour).padStart(2, '0')}:{String(b.origInput.clockMinute).padStart(2, '0')}。
        </div>
      )}
      {onShare && (
        <button type="button" onClick={onShare} style={{
          width: '100%', marginTop: 16, padding: '10px', borderRadius: 8,
          border: '1px solid var(--ac-bdr)', background: 'transparent',
          color: 'var(--ac)', fontSize: 12.5, cursor: 'pointer',
        }}>✦ 生成分享卡片</button>
      )}
      <ReportExport chart={chart} onUpgrade={onUpgrade} />
    </div>
  );
}

interface Props {
  chart: ZiweiChart;
  selectedPalace: Palace | null;
  onShare: () => void;
  onUpgrade?: () => void;
}

export default function ChartSidebar({ chart, selectedPalace, onShare, onUpgrade }: Props) {
  const [tab, setTab] = useState<TabKey>('ai');
  // 每个 tab 都固定为内容区的完整高度并自行滚动，避免长内容把整页撑高。
  const hold = (key: TabKey): React.CSSProperties => ({
    display: tab === key ? 'block' : 'none',
    height: '100%',
    minHeight: 0,
    overflowY: 'auto',
  });

  return (
    <div className="chart-sidebar" style={{
      display: 'flex', flexDirection: 'column', gap: 12,
      height: 'clamp(520px, calc(100vh - 150px), 820px)',
      minHeight: 0,
    }}>
      <div style={{
        display: 'flex', gap: 4, padding: 4, borderRadius: 10, flexShrink: 0,
        background: 'var(--bg-1)', border: '1px solid var(--bdr)',
      }}>
        {TABS.map(t => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)} style={{
            flex: 1, padding: '8px 4px', borderRadius: 7, border: 'none',
            cursor: 'pointer', fontSize: 12.5, whiteSpace: 'nowrap',
            background: tab === t.key ? 'var(--bg-card)' : 'transparent',
            color: tab === t.key ? 'var(--tx-0)' : 'var(--tx-3)',
            fontWeight: tab === t.key ? 600 : 400,
            boxShadow: tab === t.key ? '0 1px 4px rgba(0,0,0,0.08)' : 'none',
          }}>{t.label}</button>
        ))}
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        <div style={hold('ai')}>
          <InsightPanel chart={chart} selectedPalace={selectedPalace} />
        </div>
        <div style={hold('duanyu')}>
          <DuanyuPanel chart={chart} active={tab === 'duanyu'} onShare={onShare} onUpgrade={onUpgrade} />
        </div>
        <div style={hold('fortune')}>
          <FortunePanel chart={chart} active={tab === 'fortune'} onUpgrade={onUpgrade} />
        </div>
        <div style={hold('profile')}>
          <ProfilePanel chart={chart} onShare={onShare} onUpgrade={onUpgrade} />
        </div>
      </div>
    </div>
  );
}
