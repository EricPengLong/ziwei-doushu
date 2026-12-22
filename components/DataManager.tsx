'use client';

/**
 * 「我的数据」自助管理：导出全部数据、删除单条分享、清空本机并退出云账号、注销云账号。
 * 账号与数据都在自托管 MySQL 里，因此注销账号可以真正删干净。
 */
import { useCallback, useEffect, useState } from 'react';
import { useVault } from './VaultProvider';
import { emptyVault, formatWhen } from '@/lib/vault/types';
import {
  cloudSignOut, clearCloudVault, deleteCloudShare, deleteCloudAccount,
} from '@/lib/cloud/sync';

interface ShareRow {
  token: string;
  title: string;
  kind: string;
  created_at: string;
}

const btn: React.CSSProperties = {
  padding: '9px 14px', borderRadius: 9, fontSize: 12.5, cursor: 'pointer',
  border: '1px solid var(--bdr-med)', background: 'var(--bg-card)', color: 'var(--tx-1)',
};

export default function DataManager() {
  const { vault, cloudUser, afterLogout } = useVault();
  const [shares, setShares] = useState<ShareRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const loadShares = useCallback(async () => {
    try {
      const r = await fetch('/api/share');
      const j = await r.json();
      setShares(Array.isArray(j.shares) ? j.shares : []);
    } catch { setShares([]); }
  }, []);

  useEffect(() => { void loadShares(); }, [loadShares]);

  const exportAll = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const [a, o, s] = await Promise.all([
        fetch('/api/auth').then(r => r.json()).catch(() => ({})),
        fetch('/api/orders').then(r => r.json()).catch(() => ({})),
        fetch('/api/share').then(r => r.json()).catch(() => ({})),
      ]);
      const payload = {
        exportedAt: new Date().toISOString(),
        note: '紫微命盘 · 本地完整版自助导出。包含资产库、本地账户、模拟订单与公开分享记录。',
        vault,
        account: a.user || null,
        orders: o.orders || [],
        shares: s.shares || [],
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const el = document.createElement('a');
      el.href = url;
      el.download = `紫微命盘_我的数据_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(el);
      el.click();
      el.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMsg('已导出 JSON 文件，包含命盘、对话、流年、足迹、账户、订单与分享记录。');
    } catch {
      setErr('导出失败，请稍后重试');
    } finally { setBusy(false); }
  };

  const removeShare = async (token: string) => {
    setBusy(true); setErr(''); setMsg('');
    try {
      await fetch(`/api/share?token=${encodeURIComponent(token)}`, { method: 'DELETE' });
      if (cloudUser) {
        try { await deleteCloudShare(token); } catch { /* 云端副本删除失败不影响本地 */ }
      }
      await loadShares();
      setMsg('分享已删除，原链接随即失效。');
    } catch { setErr('删除失败，请稍后重试'); }
    finally { setBusy(false); }
  };

  const deleteAccount = async () => {
    const ok = window.confirm(
      '确定彻底注销云同步账号吗？\n\n'
      + '数据库中的账号、会话、云端命盘与足迹、该账号创建的公开分享链接都会被删除，'
      + '其他设备将无法再用这个账号登录。本机档案不受影响。此操作不可撤销，建议先导出备份。',
    );
    if (!ok) return;
    setBusy(true); setErr('');
    try {
      await deleteCloudAccount();
      afterLogout();
      setMsg('云同步账号已彻底注销，本机档案仍保留。');
    } catch (e) {
      setErr((e as Error)?.message || '注销失败，请稍后重试');
    } finally { setBusy(false); }
  };

  const wipe = async () => {
    const ok = window.confirm(
      '确定清空本机全部命盘档案、AI 对话、足迹与积分，并退出云同步账号吗？\n\n'
      + '数据库中该账号的云端资产行也会一并清空（账号本身保留）。此操作不可撤销。建议先点「导出我的数据」备份。',
    );
    if (!ok) return;
    setBusy(true); setErr('');
    // 先关掉本地推送，避免清空过程中防抖任务又把旧数据写回云端
    afterLogout();
    if (cloudUser) {
      try { await clearCloudVault(); } catch { /* 云端不可达时仍清本机 */ }
      try { await cloudSignOut(); } catch { /* ignore */ }
    }
    await fetch('/api/vault', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vault: emptyVault() }),
    }).catch(() => {});
    window.location.reload();
  };

  return (
    <div style={{
      borderRadius: 14, padding: 18, background: 'var(--bg-card)',
      border: '1px solid var(--bdr)', gridColumn: '1 / -1',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <strong style={{ fontSize: 14, color: 'var(--tx-0)' }}>我的数据 · 自助管理</strong>
        <span style={{ fontSize: 12, color: 'var(--tx-3)' }}>
          {Object.keys(vault.charts || {}).length} 张盘 · {vault.events.length} 条足迹 · {shares.length} 个分享
        </span>
      </div>
      <p style={{ fontSize: 12, color: 'var(--tx-3)', lineHeight: 1.8, margin: '0 0 14px' }}>
        命盘档案、账户与分享都保存在本机 MySQL 的 <strong>zhiwei</strong> 库；登录云同步后，同一账号可在其他设备读回并合并。
        你可以随时导出备份、删除单条分享、清空本机数据，或彻底注销云账号。
      </p>

      <div className="data-manager-row" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={{ ...btn, borderColor: 'var(--ac)', color: 'var(--ac)' }}
          disabled={busy} onClick={() => { void exportAll(); }}>
          ⬇ 导出我的数据（JSON）
        </button>
        <button type="button" style={{ ...btn, color: '#c25b4e' }}
          disabled={busy} onClick={() => { void wipe(); }}>
          清空并退出云账号
        </button>
        {cloudUser && (
          <button type="button" style={{ ...btn, color: '#c25b4e' }}
            disabled={busy} onClick={() => { void deleteAccount(); }}>
            注销云账号
          </button>
        )}
        {msg && <span style={{ fontSize: 12, color: '#3d9a6c' }}>{msg}</span>}
        {err && <span style={{ fontSize: 12, color: '#c25b4e' }}>{err}</span>}
      </div>

      {shares.length > 0 && (
        <div style={{ marginTop: 16, borderTop: '1px solid var(--bdr)', paddingTop: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--tx-2)', marginBottom: 8 }}>我创建的公开分享</div>
          {shares.map(s => (
            <div key={s.token} style={{
              display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
              padding: '8px 0', borderBottom: '1px solid var(--bdr)',
            }}>
              <span style={{ fontSize: 12.5, color: 'var(--tx-1)', flex: 1, minWidth: 160 }}>{s.title}</span>
              <span style={{ fontSize: 11, color: 'var(--tx-3)' }}>{formatWhen(s.created_at, 'date')}</span>
              <button type="button" style={{ ...btn, padding: '4px 10px', fontSize: 11.5, color: '#c25b4e' }}
                disabled={busy} onClick={() => { void removeShare(s.token); }}>
                删除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
