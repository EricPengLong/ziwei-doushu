'use client';

/** 缘分 PK：与已存档案或手输生日做匹配，生成可分享的公开缘分卡。 */
import { useMemo, useState } from 'react';
import { useVault } from './VaultProvider';
import { compatScore } from '@/lib/ziwei/play';
import { createCloudShare } from '@/lib/cloud/sync';
import { shortId, todayKey } from '@/lib/vault/types';
import type { BirthInfo } from '@/lib/ziwei/types';

const HOURS = ['子(23-1)', '丑(1-3)', '寅(3-5)', '卯(5-7)', '辰(7-9)', '巳(9-11)',
  '午(11-13)', '未(13-15)', '申(15-17)', '酉(17-19)', '戌(19-21)', '亥(21-23)'];

const field: React.CSSProperties = {
  padding: '8px 10px', borderRadius: 8, fontSize: 12.5,
  border: '1px solid var(--bdr-med)', background: 'var(--bg-1)', color: 'var(--tx-0)',
};

export default function CompatCard({ myBirth, myKey }: { myBirth?: BirthInfo; myKey?: string }) {
  const { vault, update, cloudUser } = useVault();
  const others = useMemo(
    () => Object.values(vault.charts).filter(c => c.key !== myKey),
    [vault.charts, myKey],
  );
  const [selected, setSelected] = useState('');
  const [manual, setManual] = useState(false);
  const [form, setForm] = useState({ year: 1995, month: 6, day: 15, hour: 3, gender: 'female' as 'male' | 'female' });
  const [result, setResult] = useState<ReturnType<typeof compatScore> | null>(null);
  const [peerLabel, setPeerLabel] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState(false);

  const peerBirth: BirthInfo | null = useMemo(() => {
    if (manual) return { ...form, name: '对方' } as BirthInfo;
    const row = others.find(c => c.key === selected);
    return row ? row.birth : null;
  }, [manual, form, others, selected]);

  const run = () => {
    if (!myBirth || !peerBirth) { setMsg('请先起盘，并选择或填写对方的生日'); return; }
    // 用局部变量写入足迹：setState 是异步的，读 peerLabel 会拿到上一次的空标题
    const label = manual ? `${form.year}-${form.month}-${form.day}` : (others.find(c => c.key === selected)?.name || '对方');
    setResult(compatScore(myBirth, peerBirth));
    setPeerLabel(label);
    setShareUrl(''); setMsg('');
    update(v => ({
      ...v,
      events: [{
        id: shortId(), kind: 'compat' as const, chartKey: myKey,
        title: `缘分 PK · ${label}`, at: new Date().toISOString(),
      }, ...v.events].slice(0, 300),
    }));
  };

  const share = async () => {
    if (!result) return;
    setBusy(true); setMsg('');
    try {
      const snapshot = {
        kind: 'compat',
        total: result.total,
        dims: result.dims,
        headline: result.headline,
        note: result.note,
        a: myBirth?.name || '我的命盘',
        b: peerLabel,
        day: todayKey(),
      };
      const r = await fetch('/api/share', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `${snapshot.a} × ${peerLabel} 的缘分卡`,
          chartKey: myKey || '', kind: 'compat', snapshot,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '生成失败');
      if (cloudUser) {
        try { await createCloudShare({ token: j.token, title: `${snapshot.a} × ${peerLabel} 的缘分卡`, chartKey: myKey, kind: 'compat', snapshot }); }
        catch { /* 云端失败不影响本地短链 */ }
      }
      setShareUrl(j.url);
      update(v => ({
        ...v, points: (v.points || 0) + 5,
        events: [{ id: shortId(), kind: 'share' as const, chartKey: myKey, title: `分享缘分卡 · ${peerLabel}`,
          detail: j.url, at: new Date().toISOString(), payload: { token: j.token } },
          ...v.events].slice(0, 300),
      }));
    } catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ borderRadius: 14, padding: 18, background: 'var(--bg-card)', border: '1px solid var(--bdr)', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 14, color: 'var(--tx-0)' }}>♥ 缘分 PK</strong>
        <button type="button" onClick={() => { setManual(!manual); setResult(null); setShareUrl(''); }}
          style={{ fontSize: 11.5, color: 'var(--ac)', background: 'none', border: 'none', cursor: 'pointer' }}>
          {manual ? '改用已有档案' : '手动输入生日'}
        </button>
      </div>
      <p style={{ fontSize: 12, color: 'var(--tx-3)', margin: 0, lineHeight: 1.7 }}>
        从已保存的亲友档案里挑一个人，或直接填写生日，生成一张可以发给对方的缘分卡。
      </p>

      {manual ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8 }}>
          <input type="number" value={form.year} onChange={e => setForm({ ...form, year: Number(e.target.value) })} style={field} aria-label="出生年" />
          <input type="number" min={1} max={12} value={form.month} onChange={e => setForm({ ...form, month: Number(e.target.value) })} style={field} aria-label="出生月" />
          <input type="number" min={1} max={31} value={form.day} onChange={e => setForm({ ...form, day: Number(e.target.value) })} style={field} aria-label="出生日" />
          <select value={form.hour} onChange={e => setForm({ ...form, hour: Number(e.target.value) })} style={{ ...field, gridColumn: 'span 2' }}>
            {HOURS.map((h, i) => <option key={h} value={i}>{h}</option>)}
          </select>
          <select value={form.gender} onChange={e => setForm({ ...form, gender: e.target.value as 'male' | 'female' })} style={field}>
            <option value="female">女</option><option value="male">男</option>
          </select>
        </div>
      ) : (
        <select value={selected} onChange={e => { setSelected(e.target.value); setResult(null); setShareUrl(''); }} style={field}>
          <option value="">{others.length ? '选择一位已存档案…' : '还没有其他档案，可点右上「手动输入生日」'}</option>
          {others.map(c => <option key={c.key} value={c.key}>{c.name || c.label} · {c.label}</option>)}
        </select>
      )}

      <button type="button" onClick={run} style={{
        padding: '9px 14px', borderRadius: 9, fontSize: 13, cursor: 'pointer',
        border: '1px solid var(--ac)', color: 'var(--ac)', background: 'transparent',
      }}>算一算缘分</button>

      {result && (
        <>
          <div style={{ padding: 14, borderRadius: 10, background: 'var(--bg-1)', border: '1px solid var(--bdr)' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
              <span style={{ fontSize: 30, fontWeight: 700, color: 'var(--ac)' }}>{result.total}</span>
              <span style={{ fontSize: 12.5, color: 'var(--tx-2)' }}>分 · {result.headline}</span>
            </div>
            {result.dims.map(d => (
              <div key={d.label} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                <span style={{ fontSize: 11.5, color: 'var(--tx-3)', width: 58 }}>{d.label}</span>
                <div style={{ flex: 1, height: 6, borderRadius: 3, background: 'var(--bdr)' }}>
                  <div style={{ width: `${d.score}%`, height: '100%', borderRadius: 3, background: 'var(--ac)' }} />
                </div>
                <span style={{ fontSize: 11.5, color: 'var(--tx-2)', width: 24, textAlign: 'right' }}>{d.score}</span>
              </div>
            ))}
          </div>
          {!shareUrl ? (
            <button type="button" disabled={busy} onClick={() => { void share(); }} style={{
              padding: '9px 14px', borderRadius: 9, fontSize: 13, cursor: 'pointer',
              border: '1px solid var(--bdr-med)', background: 'var(--bg-1)', color: 'var(--tx-1)',
            }}>{busy ? '生成中…' : '生成公开缘分卡链接'}</button>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <a href={shareUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: 'var(--ac)', wordBreak: 'break-all' }}>{shareUrl}</a>
              <button type="button" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(shareUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1600);
                } catch {
                  setMsg('复制失败，请手动选中链接复制。');
                }
              }} style={{ fontSize: 11.5, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--bdr-med)', background: 'transparent', color: 'var(--tx-2)', cursor: 'pointer' }}>{copied ? '✓ 已复制' : '复制'}</button>
            </div>
          )}
          <p style={{ fontSize: 11, color: 'var(--tx-3)', margin: 0 }}>{result.note}</p>
        </>
      )}
      {msg && <div style={{ fontSize: 12, color: '#c25b4e' }}>{msg}</div>}
    </div>
  );
}
