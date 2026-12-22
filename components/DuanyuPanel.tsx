'use client';

/**
 * 13 维断语面板 —— 对应线上商业版的「断语库」内容
 * 数据源：本地 dataset-v4/ 的 v4.0 解读数据集（CC BY 4.0）
 */
import { useEffect, useRef, useState } from 'react';
import type { ZiweiChart } from '@/lib/ziwei/types';
import {
  TOPIC_KEYS, TOPIC_LABELS, RELATIVE_TOPICS, makeKey, type TopicKey,
} from '@/lib/dataset/meta';

interface ReadingData {
  key: string;
  mainStar: string | null;
  totalChars: number;
  charCounts: Record<string, number>;
  topics: Record<TopicKey, string>;
  source: string;
  member?: boolean;
  lockedTopics?: TopicKey[];
  freeTopics?: TopicKey[];
  quota?: { used: number; limit: number };
}

function Inline({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return (
    <>
      {parts.map((p, i) => i % 2 === 0
        ? <span key={i}>{p}</span>
        : <strong key={i} style={{ color: 'var(--tx-0)', fontWeight: 600 }}>{p}</strong>)}
    </>
  );
}

/** 轻量 Markdown 渲染：数据集里只用到加粗小标题、引用、列表与段落 */
export function RichText({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div style={{ fontSize: 13.5, lineHeight: 1.85, color: 'var(--tx-2)' }}>
      {lines.map((raw, i) => {
        const t = raw.trim();
        if (!t) return <div key={i} style={{ height: 9 }} />;
        const section = /^\*\*【(.+?)】\*\*$/.exec(t) || /^【(.+?)】$/.exec(t);
        if (section) {
          return (
            <div key={i} style={{ paddingTop: i === 0 ? 0 : 13, paddingBottom: 5 }}>
              <span style={{
                fontSize: 12.5, fontWeight: 600, color: 'var(--ac)',
                letterSpacing: '0.05em',
              }}>【{section[1]}】</span>
            </div>
          );
        }
        if (t.startsWith('> ') || t.startsWith('「')) {
          return (
            <div key={i} style={{
              borderLeft: '2px solid var(--ac-bdr)', paddingLeft: 12, margin: '4px 0 8px',
              color: 'var(--tx-2)', background: 'var(--bg-1)', borderRadius: '0 6px 6px 0',
              paddingTop: 6, paddingBottom: 6,
            }}>
              <Inline text={t.replace(/^>\s*/, '')} />
            </div>
          );
        }
        if (/^[-*·]\s/.test(t) || /^\d+[.、]\s/.test(t)) {
          return (
            <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 4, paddingLeft: 4 }}>
              <span style={{ color: 'var(--ac)', flexShrink: 0 }}>·</span>
              <span><Inline text={t.replace(/^[-*·]\s*/, '')} /></span>
            </div>
          );
        }
        return <div key={i} style={{ marginBottom: 5 }}><Inline text={t} /></div>;
      })}
    </div>
  );
}

interface Props {
  chart: ZiweiChart;
  active: boolean;
  onShare?: () => void;
  onUpgrade?: () => void;
}

export default function DuanyuPanel({ chart, active, onShare, onUpgrade }: Props) {
  const [data, setData] = useState<ReadingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [topic, setTopic] = useState<TopicKey>('overview');
  const [copied, setCopied] = useState(false);
  const reqKey = makeKey(chart.birthInfo);
  const loadedKey = useRef('');
  const fetching = useRef(false);

  useEffect(() => {
    if (loadedKey.current !== reqKey) {
      loadedKey.current = '';
      setData(null);
    }
    if (!active || data || loadedKey.current === reqKey || fetching.current) return;
    let cancelled = false;
    fetching.current = true;
    setError('');
    setLoading(true);
    fetch('/api/duanyu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ birthInfo: chart.birthInfo }),
    })
      .then(async r => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || '查询失败');
        return j as ReadingData;
      })
      .then(j => {
        if (cancelled) return;
        setData(j);
        loadedKey.current = reqKey;
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => { fetching.current = false; if (!cancelled) setLoading(false); });
    return () => { cancelled = true; fetching.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, reqKey, data]);

  const text = data?.topics[topic] || '';
  const locked = new Set<TopicKey>(data?.lockedTopics || []);
  const isLocked = locked.has(topic);
  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(`# ${TOPIC_LABELS[topic]}${isLocked ? '（试读）' : ''}\n\n${text}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* 剪贴板不可用时静默 */ }
  };
  const downloadAll = () => {
    if (!data) return;
    const md = TOPIC_KEYS.map(k =>
      `# ${TOPIC_LABELS[k]}${locked.has(k) ? '（会员专享 · 当前为试读片段）' : ''}\n\n${data.topics[k]}`,
    ).join('\n\n---\n\n');
    const head = [
      `# 紫微斗数 · 13 维解读（${data.key}）`,
      '',
      `数据源：${data.source} · 命宫主星 ${data.mainStar || '空宫'} · 仅供个人研究`,
      data.member ? '权益：会员全文' : '权益：免费版（3 维全文 + 10 维试读），开通会员后重新导出可获取全文',
      '',
    ].join('\n');
    const url = URL.createObjectURL(new Blob(
      [`${head}\n${md}`],
      { type: 'text/markdown;charset=utf-8' },
    ));
    const a = document.createElement('a');
    a.href = url;
    a.download = `紫微命盘_${data.key}_${data.member ? '13维全文' : '试读版'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const panel: React.CSSProperties = {
    background: 'var(--bg-card)', border: '1px solid var(--bdr)',
    borderRadius: 'var(--r-md)', padding: 16,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0 }}>
      {/* 数据源信息 */}
      <div style={{ ...panel, flexShrink: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--tx-0)' }}>✦ 13 维断语库</div>
          <span style={{
            fontSize: 10, padding: '3px 8px', borderRadius: 999,
            border: '1px solid var(--ac-bdr)', color: 'var(--ac)', whiteSpace: 'nowrap',
          }}>数据集 {data?.source || 'v4.0'}</span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.7, marginTop: 8 }}>
          {data
            ? <>命宫主星 <b style={{ color: 'var(--tx-1)' }}>{data.mainStar || '空宫'}</b> · 全盘 {data.totalChars.toLocaleString()} 字 · 确定性生成，无需 AI</>
            : <>按出生信息直接检索本地解读数据集，内容与线上断语库同源</>}
        </div>
        <div style={{ fontSize: 10.5, color: 'var(--tx-3)', marginTop: 6, fontFamily: 'monospace' }}>
          检索键 {reqKey}
        </div>
        {data && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--bdr)',
            fontSize: 11, color: 'var(--tx-3)',
          }}>
            <span style={{
              padding: '2px 7px', borderRadius: 999, whiteSpace: 'nowrap',
              border: `1px solid ${data.member ? 'var(--ac)' : 'var(--bdr-med)'}`,
              color: data.member ? 'var(--ac)' : 'var(--tx-3)',
            }}>{data.member ? '✦ 会员 · 全文已解锁' : '免费版 · 3 维全文 + 10 维试读'}</span>
            <span>今日额度 {data.quota?.used ?? '—'}/{data.quota?.limit ?? '—'}</span>
            {!data.member && onUpgrade && (
              <button type="button" onClick={onUpgrade} style={{
                marginLeft: 'auto', fontSize: 11, padding: '4px 10px', borderRadius: 6,
                border: '1px solid var(--ac-bdr)', background: 'transparent',
                color: 'var(--ac)', cursor: 'pointer',
              }}>开通会员 →</button>
            )}
          </div>
        )}
      </div>

      {/* 13 维切换 */}
      <div style={{
        display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4,
        scrollbarWidth: 'thin', flexShrink: 0,
      }}>
        {TOPIC_KEYS.map(k => (
          <button key={k} type="button" onClick={() => setTopic(k)} style={{
            flexShrink: 0, fontSize: 11.5, padding: '6px 11px', borderRadius: 999,
            cursor: 'pointer', whiteSpace: 'nowrap',
            border: `1px solid ${topic === k ? 'var(--ac)' : 'var(--bdr-med)'}`,
            background: topic === k ? 'var(--ac)' : 'transparent',
            color: topic === k ? '#fff' : 'var(--tx-2)',
          }}>
            {locked.has(k) ? '🔒 ' : ''}{TOPIC_LABELS[k]}
          </button>
        ))}
      </div>

      {/* 正文 */}
      <div className="chat-scroll" style={{ ...panel, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '24px 0', color: 'var(--tx-3)', fontSize: 13 }}>
            <span style={{
              width: 13, height: 13, border: '2px solid var(--bdr-med)',
              borderTopColor: 'var(--ac)', borderRadius: '50%',
              animation: 'spin 0.8s linear infinite', display: 'inline-block',
            }} />
            正在检索本地数据集（流式解压约 1–2 秒）…
          </div>
        )}
        {error && (
          <div style={{ fontSize: 12.5, color: 'var(--tx-1)', lineHeight: 1.8, padding: '10px 0' }}>
            ⚠ {error}
            <div style={{ color: 'var(--tx-3)', marginTop: 8, fontSize: 11.5 }}>
              已下载 1985–2026 年；更早年份可到 Releases 补下 zst 文件放入 dataset-v4/ 即自动生效。
            </div>
          </div>
        )}
        {!loading && !error && data && (
          <>
            {RELATIVE_TOPICS.includes(topic) && (
              <div style={{
                fontSize: 11.5, lineHeight: 1.7, padding: '8px 10px', marginBottom: 12,
                borderRadius: 8, background: 'var(--bg-1)', color: 'var(--tx-3)',
                border: '1px solid var(--bdr)',
              }}>
                紫微斗数在六亲判断上有局限，倪师指出「斗数批六亲本来就比较差一点」，本维度仅供参考。
              </div>
            )}
            <div style={{ fontSize: 11, color: 'var(--tx-3)', marginBottom: 10 }}>
              {TOPIC_LABELS[topic]} · {isLocked
                ? `试读 ${text.length} 字 / 全文 ${data.charCounts[topic]?.toLocaleString() || '—'} 字`
                : `${(data.charCounts[topic] || text.length).toLocaleString()} 字`}
            </div>
            <RichText text={text} />
            {isLocked && (
              <div style={{
                marginTop: 14, padding: 16, borderRadius: 10, textAlign: 'center',
                background: 'var(--bg-1)', border: '1px dashed var(--ac-bdr)',
              }}>
                <div style={{ fontSize: 13, color: 'var(--tx-0)', fontWeight: 600, marginBottom: 6 }}>
                  🔒 该维度为会员专享
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--tx-3)', lineHeight: 1.8, marginBottom: 12 }}>
                  开通后可见「{TOPIC_LABELS[topic]}」全文约 {data.charCounts[topic]?.toLocaleString() || '数千'} 字，
                  并解锁完整报告导出与全部 13 维。
                </div>
                {onUpgrade && (
                  <button type="button" onClick={onUpgrade} style={{
                    padding: '8px 18px', borderRadius: 8, border: 'none', cursor: 'pointer',
                    background: 'var(--ac)', color: '#fff', fontSize: 12.5,
                  }}>✦ 查看会员套餐</button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 操作 */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
        <button type="button" onClick={copyText} disabled={!data} style={{
          fontSize: 12, padding: '7px 14px', borderRadius: 8, cursor: data ? 'pointer' : 'not-allowed',
          border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)',
        }}>{copied ? '✓ 已复制' : isLocked ? '复制试读' : '复制本维'}</button>
        <button type="button" onClick={downloadAll} disabled={!data} style={{
          fontSize: 12, padding: '7px 14px', borderRadius: 8, cursor: data ? 'pointer' : 'not-allowed',
          border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)',
        }}>{data?.member ? '下载全部 13 维 .md' : '下载试读版 .md'}</button>
        {onShare && (
          <button type="button" onClick={onShare} style={{
            fontSize: 12, padding: '7px 14px', borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--ac-bdr)', background: 'transparent', color: 'var(--ac)',
          }}>生成分享图</button>
        )}
      </div>
    </div>
  );
}
