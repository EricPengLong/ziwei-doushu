'use client';

/** 流年运势简报：以本命盘 + 指定年份的流年四化/三方四正生成流式解读 */
import { useEffect, useRef, useState } from 'react';
import type { ZiweiChart } from '@/lib/ziwei/types';
import { BRANCHES, STEMS } from '@/lib/ziwei/constants';
import { useVault } from '@/components/VaultProvider';
import { chartKeyOf, shortId, siteYear, type VaultChart } from '@/lib/vault/types';
import { RichText } from './DuanyuPanel';

type Focus = 'all' | 'career' | 'love' | 'wealth' | 'health';
const FOCUS: { key: Focus; label: string }[] = [
  { key: 'all', label: '综合' },
  { key: 'career', label: '事业' },
  { key: 'love', label: '感情' },
  { key: 'wealth', label: '财运' },
  { key: 'health', label: '健康' },
];

interface Props {
  chart: ZiweiChart;
  active: boolean;
  onUpgrade?: () => void;
}

function ganZhi(year: number) {
  const stem = ((year - 4) % 10 + 10) % 10;
  const branch = ((year - 4) % 12 + 12) % 12;
  return `${STEMS[stem]}${BRANCHES[branch]}`;
}

export default function FortunePanel({ chart, active, onUpgrade }: Props) {
  const thisYear = siteYear();
  const [year, setYear] = useState(thisYear);
  const [focus, setFocus] = useState<Focus>('all');
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [needUpgrade, setNeedUpgrade] = useState(false);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { vault, update } = useVault();
  const key = chartKeyOf(chart.birthInfo);
  const saved = vault.charts[key]?.fortunes || [];

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [text]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const run = async () => {
    if (loading) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError('');
    setNeedUpgrade(false);
    setText('');
    try {
      const res = await fetch('/api/fortune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chart, year, focus }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let msg = '生成失败，请稍后再试';
        try {
          const j = await res.json();
          msg = j.error || msg;
          if (j.upgrade) setNeedUpgrade(true);
        } catch { /* 非 JSON */ }
        throw new Error(msg);
      }
      if (!res.body) throw new Error('无响应流');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let acc = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            acc += JSON.parse(payload).delta?.text ?? '';
            setText(acc);
          } catch { /* 半截 JSON 跳过 */ }
        }
      }
      if (acc.trim()) {
        const now = new Date().toISOString();
        update(v => {
          const prev: VaultChart | undefined = v.charts[key];
          const fortunes = [
            { year, focus, text: acc, at: now },
            ...(prev?.fortunes || []).filter(f => !(f.year === year && f.focus === focus)),
          ].slice(0, 12);
          const row: VaultChart = {
            key,
            name: prev?.name || '',
            label: prev?.label || '',
            birth: chart.birthInfo,
            note: prev?.note,
            tags: prev?.tags || [],
            favorite: prev?.favorite || false,
            messages: prev?.messages || [],
            fortunes,
            lastOpenedAt: prev?.lastOpenedAt || now,
            updatedAt: now,
          };
          return {
            ...v,
            charts: { ...v.charts, [key]: row },
            points: (v.points || 0) + 3,
            events: [{
              id: shortId(), kind: 'fortune' as const, chartKey: key,
              title: `${year} 年流年简报 · ${FOCUS.find(f => f.key === focus)?.label || ''}`,
              at: now,
            }, ...v.events].slice(0, 300),
          };
        });
      }
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError') setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const save = (asMarkdown: boolean) => {
    if (!text) return;
    if (!asMarkdown) {
      void navigator.clipboard.writeText(`${year} 年流年运势简报\n\n${text}`)
        .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); })
        .catch(() => setError('复制失败，请手动选中文本复制。'));
      return;
    }
    const url = URL.createObjectURL(new Blob(
      [`# ${year} 年（${ganZhi(year)}）流年运势简报\n\n生成于 ${new Date().toLocaleString('zh-CN')} · 本地完整版\n\n${text}\n\n---\n命理属传统术数，仅供参考，不作人生重大决定的唯一依据。\n`],
      { type: 'text/markdown;charset=utf-8' },
    ));
    const a = document.createElement('a');
    a.href = url;
    a.download = `流年运势_${year}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻 revoke 在部分浏览器会让下载落空，与 DataManager 的导出保持一致
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const panel: React.CSSProperties = {
    background: 'var(--bg-card)', border: '1px solid var(--bdr)',
    borderRadius: 'var(--r-md)', padding: 16,
  };

  return (
    <div aria-hidden={!active} style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0 }}>
      <div style={{ ...panel, flexShrink: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--tx-0)' }}>✦ 流年运势简报</div>
          <span style={{
            fontSize: 10, padding: '3px 8px', borderRadius: 999,
            border: '1px solid var(--ac-bdr)', color: 'var(--ac)', whiteSpace: 'nowrap',
          }}>AI 流式生成</span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.7, marginTop: 8 }}>
          按流年地支定流年命宫，叠加该年天干四化到本命盘，结合三方四正与当前大限解读。
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
          <select value={year} onChange={e => setYear(Number(e.target.value))} style={{
            padding: '7px 10px', borderRadius: 8, fontSize: 12.5,
            border: '1px solid var(--bdr-med)', background: 'var(--bg-1)', color: 'var(--tx-0)',
          }}>
            {Array.from({ length: 12 }, (_, i) => thisYear - 3 + i).map(y => (
              <option key={y} value={y}>{y} 年 · {ganZhi(y)}</option>
            ))}
          </select>
          <button type="button" onClick={() => void run()} disabled={loading} style={{
            padding: '8px 16px', borderRadius: 8, border: 'none', cursor: 'pointer',
            background: 'var(--ac)', color: '#fff', fontSize: 12.5,
            opacity: loading ? 0.6 : 1,
          }}>{loading ? '生成中…' : text ? '重新生成' : '生成简报'}</button>
          {loading && (
            <button type="button" onClick={() => abortRef.current?.abort()} style={{
              padding: '8px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12,
              border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-3)',
            }}>停止</button>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
          {FOCUS.map(f => (
            <button key={f.key} type="button" onClick={() => setFocus(f.key)} style={{
              fontSize: 11.5, padding: '5px 10px', borderRadius: 999, cursor: 'pointer',
              border: `1px solid ${focus === f.key ? 'var(--ac)' : 'var(--bdr-med)'}`,
              background: focus === f.key ? 'var(--ac)' : 'transparent',
              color: focus === f.key ? '#fff' : 'var(--tx-2)',
            }}>{f.label}</button>
          ))}
        </div>
        {saved.length > 0 && (
          <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--tx-3)' }}>已存简报</span>
            {saved.map((f, i) => (
              <button key={`${f.year}-${f.focus}-${i}`} type="button"
                onClick={() => { setYear(f.year); setFocus(f.focus as Focus); setText(f.text); setError(''); }}
                style={{
                  fontSize: 11, padding: '4px 9px', borderRadius: 999, cursor: 'pointer',
                  border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)',
                }}>
                {f.year} · {FOCUS.find(x => x.key === f.focus)?.label || f.focus}
              </button>
            ))}
          </div>
        )}
      </div>

      <div ref={scrollRef} className="chat-scroll" style={{ ...panel, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {error && (
          <div style={{ fontSize: 12.5, color: 'var(--tx-1)', lineHeight: 1.8 }}>
            ⚠ {error}
            {needUpgrade && onUpgrade && (
              <div style={{ marginTop: 10 }}>
                <button type="button" onClick={onUpgrade} style={{
                  padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
                  border: '1px solid var(--ac-bdr)', background: 'transparent', color: 'var(--ac)', fontSize: 12,
                }}>查看会员套餐 →</button>
              </div>
            )}
          </div>
        )}
        {!error && !text && !loading && (
          <div style={{ fontSize: 12.5, color: 'var(--tx-3)', lineHeight: 1.9, padding: '10px 0' }}>
            选择年份与侧重点，点「生成简报」。
            <br />默认解读 {thisYear} 年（{ganZhi(thisYear)}）。
            <br />免费用户每日 2 次，会员每日 30 次。
          </div>
        )}
        {text && <RichText text={text} />}
        {loading && (
          <span style={{
            display: 'inline-block', width: 6, height: 14, marginLeft: 2,
            background: 'var(--ac)', opacity: 0.6, animation: 'pulse 1s infinite',
          }} />
        )}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        <button type="button" onClick={() => save(false)} disabled={!text} style={{
          fontSize: 12, padding: '7px 14px', borderRadius: 8,
          cursor: text ? 'pointer' : 'not-allowed',
          border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)',
        }}>{copied ? '✓ 已复制' : '复制简报'}</button>
        <button type="button" onClick={() => save(true)} disabled={!text} style={{
          fontSize: 12, padding: '7px 14px', borderRadius: 8,
          cursor: text ? 'pointer' : 'not-allowed',
          border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)',
        }}>下载 .md</button>
      </div>
    </div>
  );
}
