'use client';

/**
 * 公开分享页：链接可以发给任何人，对方无需登录即可查看。
 * 分享卡存在 MySQL zhiwei.zw_shares；/api/cloud/share 与 /api/share 读同一张表，互为兜底。
 */
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { readCloudShare, type ShareRecord } from '@/lib/cloud/sync';

export default function SharePage() {
  const { token } = useParams<{ token: string }>();
  const [row, setRow] = useState<ShareRecord | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing'>('loading');

  useEffect(() => {
    let alive = true;
    (async () => {
      let found: ShareRecord | null = null;
      try { found = await readCloudShare(token); } catch { /* 云端不可达则走本地 */ }
      if (!found) {
        try {
          const r = await fetch(`/api/share?token=${encodeURIComponent(token)}`);
          const j = await r.json();
          if (r.ok && j.share) found = {
            token: j.share.token, title: j.share.title, chart_key: j.share.chart_key,
            kind: j.share.kind, snapshot: j.share.snapshot,
            owner_name: null, created_at: j.share.created_at,
          };
        } catch { /* ignore */ }
      }
      if (!alive) return;
      setRow(found);
      setState(found ? 'ok' : 'missing');
    })();
    return () => { alive = false; };
  }, [token]);

  if (state === 'loading') {
    return <Shell><p style={{ color: 'var(--tx-3)', fontSize: 13 }}>正在打开分享…</p></Shell>;
  }
  if (state === 'missing' || !row) {
    return (
      <Shell>
        <h1 style={{ fontSize: 20, color: 'var(--tx-0)' }}>分享不存在或已过期</h1>
        <p style={{ fontSize: 13, color: 'var(--tx-3)' }}>这张卡片可能已被移除，或者链接不完整。</p>
        <Cta />
      </Shell>
    );
  }

  const s = row.snapshot || {};
  const isCompat = row.kind === 'compat' || s.kind === 'compat';
  const dims = Array.isArray(s.dims) ? s.dims as { label: string; score: number }[] : [];
  const tags = Array.isArray(s.tags) ? s.tags as string[] : [];

  return (
    <Shell>
      <div style={{
        borderRadius: 18, padding: 28, maxWidth: 560, width: '100%',
        background: 'var(--bg-card)', border: '1px solid var(--bdr-heavy)',
        boxShadow: '0 20px 60px rgba(0,0,0,.22)',
      }}>
        <div style={{ fontSize: 11.5, color: 'var(--tx-3)', letterSpacing: 2, marginBottom: 14 }}>
          紫微命盘 · {isCompat ? '缘分卡' : '命格卡'}
        </div>
        <h1 style={{ fontSize: 22, color: 'var(--tx-0)', margin: '0 0 6px', lineHeight: 1.4 }}>{row.title}</h1>
        {!!s.day && <p style={{ fontSize: 11.5, color: 'var(--tx-3)', margin: '0 0 18px' }}>{String(s.day)}</p>}

        {isCompat ? (
          <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, padding: '16px 0', borderTop: '1px solid var(--bdr)', borderBottom: '1px solid var(--bdr)' }}>
              <span style={{ fontSize: 46, fontWeight: 700, color: 'var(--ac)', lineHeight: 1 }}>{String(s.total ?? '—')}</span>
              <span style={{ fontSize: 13, color: 'var(--tx-2)' }}>分 · {String(s.headline || '')}</span>
            </div>
            <div style={{ margin: '16px 0' }}>
              {dims.map((d, i) => (
                <div key={`${d.label}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--tx-3)', width: 62 }}>{d.label}</span>
                  <div style={{ flex: 1, height: 7, borderRadius: 4, background: 'var(--bdr)' }}>
                    <div style={{ width: `${Number(d.score) || 0}%`, height: '100%', borderRadius: 4, background: 'var(--ac)' }} />
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--tx-2)', width: 26, textAlign: 'right' }}>{d.score}</span>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--tx-2)', lineHeight: 1.8 }}>
              {String(s.a || '我')} × {String(s.b || '对方')}
            </p>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '18px 0' }}>
              {tags.map((t, i) => (
                <span key={`${t}-${i}`} style={{
                  fontSize: 12, padding: '6px 12px', borderRadius: 999,
                  border: '1px solid var(--ac)', color: 'var(--ac)', background: 'var(--bg-1)',
                }}>{t}</span>
              ))}
            </div>
            {!!s.summary && (
              <p style={{ fontSize: 13.5, color: 'var(--tx-1)', lineHeight: 1.9, whiteSpace: 'pre-wrap' }}>
                {String(s.summary)}
              </p>
            )}
            {!!s.mainStar && (
              <p style={{ fontSize: 12.5, color: 'var(--tx-3)' }}>命宫主星 · {String(s.mainStar)}</p>
            )}
          </>
        )}

        <div style={{ marginTop: 24, paddingTop: 14, borderTop: '1px solid var(--bdr)', fontSize: 11, color: 'var(--tx-3)', lineHeight: 1.7 }}>
          {String(s.note || '内容为传统文化学习与娱乐参考，不构成任何现实决策依据。')}
          <br />分享自「紫微命盘」· 数据来自 CC BY 4.0 v4.0 数据集
        </div>
      </div>
      <Cta />
    </Shell>
  );
}

function Cta() {
  return (
    <Link href="/chart" style={{
      marginTop: 20, padding: '11px 22px', borderRadius: 10, textDecoration: 'none',
      background: 'var(--ac)', color: '#fff', fontSize: 13.5, fontWeight: 600,
    }}>我也排一张 →</Link>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main style={{
      minHeight: '100vh', display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: 12,
      padding: '32px 16px', background: 'var(--bg-0, var(--bg-1))',
    }}>
      {children}
      <Link href="/" style={{ fontSize: 11.5, color: 'var(--tx-3)', marginTop: 8 }}>返回首页</Link>
    </main>
  );
}
