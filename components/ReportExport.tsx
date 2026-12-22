'use client';

/**
 * 完整命盘报告导出
 *
 * 生成自包含的 HTML（可直接打印为 PDF）：档案 + 13 维断语 + 免责 + 水印。
 * 会员导出 13 维全文，免费用户导出 3 维全文 + 其余试读并明确标注。
 */
import { useState } from 'react';
import type { ZiweiChart } from '@/lib/ziwei/types';
import { TOPIC_KEYS, TOPIC_LABELS, makeKey, HOUR_NAMES, type TopicKey } from '@/lib/dataset/meta';
import { BRANCHES } from '@/lib/ziwei/constants';

interface Props { chart: ZiweiChart; onUpgrade?: () => void }

interface Reading {
  key: string; source: string; mainStar: string | null;
  topics: Record<TopicKey, string>; charCounts: Record<string, number>;
  member: boolean; lockedTopics: TopicKey[];
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] || c));
}

/** 先转义再处理加粗，避免数据集文本被当成 HTML 标签 */
function inline(s: string): string {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function mdToHtml(text: string): string {
  return text.split('\n').map(line => {
    const t = line.trim();
    if (!t) return '<div class="gap"></div>';
    const sec = /^\*\*【(.+?)】\*\*$/.exec(t) || /^【(.+?)】$/.exec(t);
    if (sec) return `<h3>【${esc(sec[1])}】</h3>`;
    if (t.startsWith('> ') || t.startsWith('「')) {
      return `<blockquote>${inline(t.replace(/^>\s*/, ''))}</blockquote>`;
    }
    if (/^[-*·]\s/.test(t) || /^\d+[.、]\s/.test(t)) {
      return `<div class="li">· ${inline(t.replace(/^[-*·]\s*/, ''))}</div>`;
    }
    return `<p>${inline(t)}</p>`;
  }).join('\n');
}

function buildHtml(chart: ZiweiChart, reading: Reading): string {
  const b = chart.birthInfo;
  const l = chart.lunarInfo;
  const ming = chart.palaces.find(p => p.branch === chart.mingGongBranch);
  const dx = chart.daXians?.[chart.currentDaXianIndex];
  const major = (p?: typeof ming) => p?.stars.filter(s => s.type === 'major').map(s => s.name).join('、') || '空宫';
  const rows: [string, string][] = [
    ['姓名', b.name || '未命名'],
    ['公历生日', `${b.year}-${b.month}-${b.day}`],
    ['出生时辰', `${HOUR_NAMES[b.hour] || b.hour}时（序号 ${b.hour}）`],
    ['性别', b.gender === 'male' ? '男' : '女'],
    ['农历', `${l.lunarYear} 年 ${l.isLeapMonth ? '闰' : ''}${Math.abs(l.lunarMonth)} 月 ${l.lunarDay} 日`],
    ['四柱', l.fourPillars?.join(' · ') || '—'],
    ['命宫', `${BRANCHES[chart.mingGongBranch]}宫 · ${major(ming)}`],
    ['五行局', chart.wuxingJuName],
    ['命主 / 身主', `${chart.mingZhu || '—'} / ${chart.shenZhu || '—'}`],
    ['当前大限', dx ? `${dx.startAge}–${dx.endAge} 岁 · ${dx.palaceName}` : '—'],
    ['命宫主星', reading.mainStar || '空宫'],
    ['数据集键', reading.key],
  ];
  const locked = new Set(reading.lockedTopics);
  const sections = TOPIC_KEYS.map(k => `
    <section>
      <h2>${esc(TOPIC_LABELS[k])}${locked.has(k) ? '<span class="lock">会员专享 · 当前为试读</span>' : ''}</h2>
      ${mdToHtml(reading.topics[k] || '')}
      ${locked.has(k) ? '<p class="tip">全文需开通会员后重新导出。</p>' : ''}
    </section>`).join('\n');

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>紫微斗数命盘报告 · ${esc(b.name || reading.key)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: "Noto Serif SC","Songti SC",Georgia,serif; max-width: 760px; margin: 0 auto; padding: 40px 32px 80px; color: #20211d; line-height: 1.85; background: #fff; }
  h1 { font-size: 26px; letter-spacing: .08em; border-bottom: 2px solid #b8922a; padding-bottom: 12px; margin-bottom: 6px; }
  .sub { color: #777; font-size: 12px; margin-bottom: 26px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 30px; font-size: 13px; }
  td { border-bottom: 1px solid #e8e6df; padding: 7px 4px; }
  td:first-child { color: #777; width: 110px; }
  h2 { font-size: 17px; color: #8a6109; margin: 30px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #e8e6df; page-break-after: avoid; }
  h3 { font-size: 14px; color: #8a6109; margin: 16px 0 6px; }
  p { margin: 5px 0; font-size: 13.5px; }
  .gap { height: 8px; }
  .li { padding-left: 12px; font-size: 13.5px; }
  blockquote { border-left: 2px solid #b8922a; background: #faf8f2; padding: 6px 12px; margin: 8px 0; font-size: 13.5px; }
  .lock { font-size: 11px; font-weight: normal; color: #999; margin-left: 10px; }
  .tip { color: #999; font-size: 12px; }
  section { page-break-inside: auto; }
  .notice { background: #faf8f2; border: 1px solid #e8e0c8; padding: 12px 14px; font-size: 12.5px; margin-bottom: 24px; }
  .foot { margin-top: 46px; border-top: 1px solid #e8e6df; padding-top: 14px; font-size: 11px; color: #888; }
  .wm { position: fixed; top: 46%; left: 8%; font-size: 46px; color: rgba(184,146,42,.055); transform: rotate(-24deg); pointer-events: none; white-space: nowrap; }
  @media print { .wm { position: fixed; } body { padding: 12mm; } }
</style></head><body>
<div class="wm">本地完整版 · 演示报告 · ${esc(reading.key)}</div>
<h1>紫微斗数命盘报告</h1>
<div class="sub">${esc(b.name || '未命名命盘')} · 生成于 ${new Date().toLocaleString('zh-CN')} · 数据源 ${esc(reading.source)}</div>
<div class="notice">${reading.member
  ? '会员全文版：13 维断语全文已解锁。'
  : '免费试读版：3 维全文 + 10 维试读。开通会员后重新导出可获取 13 维全文。'}
<br>解读数据来自 CC BY 4.0 的 v4.0 数据集，按排盘引擎确定性生成；其中引用的倪师原话不在数据授权范围内。</div>
<h2>命盘档案</h2>
<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
${sections}
<div class="foot">本报告由本地完整版生成，含来源水印，仅供个人研究与参考。命理属传统术数，不作医疗诊断，也不作人生重大决定的唯一依据。<br>报告编号 ${esc(makeKey(b))} · ${esc(reading.source)}</div>
</body></html>`;
}

export default function ReportExport({ chart, onUpgrade }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const exportReport = async () => {
    if (busy) return;
    setBusy(true); setError(''); setDone('');
    try {
      const r = await fetch('/api/duanyu', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ birthInfo: chart.birthInfo }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '断语查询失败');
      const html = buildHtml(chart, j as Reading);
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `紫微命盘报告_${j.key}_${j.member ? '全文' : '试读'}.html`;
      a.click();
      URL.revokeObjectURL(url);
      setDone(j.member ? '全文报告已生成' : '试读版报告已生成');
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: 12 }}>
      <button type="button" onClick={() => void exportReport()} disabled={busy} style={{
        width: '100%', padding: '10px', borderRadius: 8, cursor: 'pointer',
        border: '1px solid var(--ac-bdr)', background: 'transparent',
        color: 'var(--ac)', fontSize: 12.5, opacity: busy ? 0.6 : 1,
      }}>{busy ? '正在生成报告…' : '▤ 导出完整命盘报告（可打印为 PDF）'}</button>
      <div style={{ fontSize: 10.5, color: 'var(--tx-3)', lineHeight: 1.7, marginTop: 7 }}>
        包含档案 + 13 维断语 + 来源水印与免责；会员导出全文，免费用户导出试读版。
        {onUpgrade && <button type="button" onClick={onUpgrade} style={{
          border: 'none', background: 'transparent', padding: 0, marginLeft: 4,
          color: 'var(--ac)', fontSize: 10.5, cursor: 'pointer',
        }}>解锁全文 →</button>}
      </div>
      {error && <div style={{ fontSize: 11, color: '#c0392b', marginTop: 6 }}>⚠ {error}</div>}
      {done && <div style={{ fontSize: 11, color: 'var(--ac)', marginTop: 6 }}>✓ {done}，用浏览器打开后按 Ctrl/P 可另存为 PDF</div>}
    </div>
  );
}
