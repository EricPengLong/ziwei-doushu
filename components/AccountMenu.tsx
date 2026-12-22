'use client';

/**
 * 顶部账号菜单。
 *
 * 站点有两套账号：云同步账号（邮箱 + 邮箱验证码，/api/cloud/auth）与
 * 本机账号（用户名 + 密码，/api/auth）。旧版顶部按钮只看本机账号，
 * 导致注册/登录云账号后仍显示「注册 / 登录」，这里把两套状态合并：
 * 已登录 → 显示昵称 + 可见的「退出登录」；未登录 → 显示注册入口。
 */
import { useEffect, useRef, useState } from 'react';
import { useVault } from '@/components/VaultProvider';
import { cloudSignOut } from '@/lib/cloud/sync';

export interface LocalUser {
  id: string;
  username: string;
  member: boolean;
  memberActive?: boolean;
  plan?: string;
  memberExpireAt?: string | null;
  createdAt: string;
}

interface Props {
  /** 由页面维护的本机账号状态；不传时组件自己请求 /api/auth */
  localUser?: LocalUser | null;
  onLocalUserChange?: (u: LocalUser | null) => void;
  /** 未登录时点击「注册 / 登录」 */
  onRegister: () => void;
  /** 下拉里的账户中心 */
  onAccount?: () => void;
  /** 下拉里的云同步管理 */
  onCloud?: () => void;
  compact?: boolean;
}

const btn: React.CSSProperties = {
  padding: '6px 13px', cursor: 'pointer', fontSize: 12.5,
  border: '1px solid var(--bdr-med)', borderRadius: 8,
  background: 'var(--bg-card)', color: 'var(--tx-2)',
  whiteSpace: 'nowrap',
};

const menuItem: React.CSSProperties = {
  display: 'block', width: '100%', textAlign: 'left',
  padding: '9px 12px', borderRadius: 7, cursor: 'pointer',
  border: 'none', background: 'transparent',
  color: 'var(--tx-1)', fontSize: 12.5,
};

/** 昵称：优先云账号昵称，其次邮箱前缀，最后本机用户名 */
function displayName(
  cloud: { email: string; name: string | null } | null,
  local: LocalUser | null,
): string {
  if (cloud) return cloud.name?.trim() || cloud.email.split('@')[0] || cloud.email;
  return local?.username || '';
}

export default function AccountMenu({
  localUser, onLocalUserChange, onRegister, onAccount, onCloud, compact,
}: Props) {
  const { cloudUser, afterLogout } = useVault();
  const [ownLocal, setOwnLocal] = useState<LocalUser | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  // 页面没托管本机账号状态时（例如 /mine），组件自己拉一次
  useEffect(() => {
    if (localUser !== undefined) return;
    // 云账号的影子身份由 AccountModal / /api/auth 内部消费，不能当成另一套本机登录
    fetch('/api/auth').then(r => r.json())
      .then(j => setOwnLocal(j.accountType === 'cloud' ? null : (j.user || null)))
      .catch(() => {});
  }, [localUser]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const local = localUser === undefined ? ownLocal : localUser;
  const signedIn = !!(cloudUser || local);
  const name = displayName(cloudUser, local);

  const signOut = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (cloudUser) {
        await cloudSignOut();
        afterLogout();
      }
      if (local) {
        const r = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'logout' }),
        });
        if (!r.ok) throw new Error('本机账号退出失败，请稍后重试');
        setOwnLocal(null);
        onLocalUserChange?.(null);
      }
      setOpen(false);
    } catch (e) {
      setError((e as Error)?.message || '退出失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  if (!signedIn) {
    return (
      <button type="button" style={{ ...btn, borderColor: 'var(--ac)', color: 'var(--ac)', padding: compact ? '6px 13px' : undefined }}
        onClick={onRegister}>☺ 注册 / 登录（邮箱）</button>
    );
  }

  return (
    <div ref={rootRef} style={{ position: 'relative', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <button type="button" style={{ ...btn, borderColor: 'var(--ac)', color: 'var(--ac)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}
        onClick={() => setOpen(v => !v)} title={cloudUser?.email || local?.username}>
        ☺ {name}{local?.member ? ' · 会员' : ''} ▾
      </button>
      <button type="button" disabled={busy} onClick={() => { void signOut(); }}
        style={{ ...btn, padding: '6px 10px', fontSize: 12 }}>
        {busy ? '退出中…' : '退出登录'}
      </button>

      {open && (
        <div style={{
          position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 120,
          minWidth: 226, padding: 8, borderRadius: 10,
          background: 'var(--bg-card)', border: '1px solid var(--bdr-med)',
          boxShadow: '0 12px 32px rgba(0,0,0,.18)',
        }}>
          <div style={{ padding: '6px 10px 10px', borderBottom: '1px solid var(--bdr)', marginBottom: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--tx-0)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {name}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--tx-3)', marginTop: 3, lineHeight: 1.6, wordBreak: 'break-all' }}>
              {cloudUser ? `☁ 云同步账号 · ${cloudUser.email}` : `◉ 本机账号 · ${local?.username}`}
            </div>
            {cloudUser && local && (
              <div style={{ fontSize: 11.5, color: 'var(--tx-3)', marginTop: 2 }}>
                同时已登录本机账号 {local.username}
              </div>
            )}
          </div>
          {onAccount && (
            <button type="button" style={menuItem}
              onClick={() => { setOpen(false); onAccount(); }}>◈ 账户中心 / 会员权益</button>
          )}
          {onCloud && (
            <button type="button" style={menuItem}
              onClick={() => { setOpen(false); onCloud(); }}>☁ 云同步与跨设备管理</button>
          )}
          <button type="button" disabled={busy} style={{ ...menuItem, color: '#c25b4e' }}
            onClick={() => { void signOut(); }}>
            {busy ? '正在退出…' : '↪ 退出登录'}
          </button>
          {error && (
            <div style={{ padding: '6px 10px', fontSize: 11.5, color: '#c25b4e', lineHeight: 1.6 }}>{error}</div>
          )}
        </div>
      )}
    </div>
  );
}
