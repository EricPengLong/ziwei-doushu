'use client';

/**
 * 全局资产库容器。
 *
 * 生命周期：
 *  1. 挂载即从 /api/vault 恢复本地快照 —— 刷新页面不再回到空表单。
 *  2. 若已登录云同步账号，先 pull MySQL 里的云端数据、幂等合并，再回写本地并 push。
 *  3. 之后任何变更先落到本地（防抖 0.6s），再同步到云端（防抖 1.5s）。
 *
 * 本机与云端数据都在同一个 MySQL zhiwei 库；未登录时功能照常可用，
 * 登录后自动把本机存量一并上传并与账号合并。
 */
import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type ReactNode,
} from 'react';
import { emptyVault, mergeVault, type Vault } from '@/lib/vault/types';
import {
  currentCloudUser, pullVault, pushVault, type CloudUser,
} from '@/lib/cloud/sync';

type SyncState = 'off' | 'syncing' | 'ok' | 'error';

interface VaultContextValue {
  vault: Vault;
  ready: boolean;
  cloudUser: CloudUser | null;
  syncState: SyncState;
  syncError: string;
  lastSyncAt: string;
  /** 有本地变更尚未成功推到云端 */
  pending: boolean;
  /** 函数式更新；自动落本地 + 云端 */
  update: (fn: (v: Vault) => Vault) => void;
  /** 手动双向同步，也用作失败后的重试 */
  syncNow: () => Promise<void>;
  retrySync: () => Promise<void>;
  /** 登录成功后重新拉取并合并 */
  afterLogin: () => Promise<void>;
  afterLogout: () => void;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const snapshot = (v: Vault): Vault => ({ ...v, updatedAt: new Date().toISOString() });

export function VaultProvider({ children }: { children: ReactNode }) {
  const [vault, setVault] = useState<Vault>(() => emptyVault());
  const [ready, setReady] = useState(false);
  const [cloudUser, setCloudUser] = useState<CloudUser | null>(null);
  const [syncState, setSyncState] = useState<SyncState>('off');
  const [syncError, setSyncError] = useState('');
  const [lastSyncAt, setLastSyncAt] = useState('');
  const [pending, setPending] = useState(false);

  const ref = useRef<Vault>(vault);
  const userRef = useRef<CloudUser | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cloudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveLocal = useCallback(async (v: Vault) => {
    try {
      await fetch('/api/vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vault: v }),
      });
    } catch { /* 离线时保留内存状态，下次变更会重试 */ }
  }, []);

  const reconcile = useCallback(async (local: Vault): Promise<Vault> => {
    const user = userRef.current;
    if (!user) { setSyncState('off'); return local; }
    setSyncState('syncing');
    try {
      const remote = await pullVault();
      const merged = remote ? mergeVault(local, remote) : local;
      await saveLocal(merged);
      // 服务端会再与数据库里的最新状态合并一次，返回的结果作为最终快照
      const confirmed = await pushVault(merged);
      if (confirmed !== merged) await saveLocal(confirmed);
      setSyncState('ok');
      setSyncError('');
      setPending(false);
      setLastSyncAt(new Date().toISOString());
      return confirmed;
    } catch (e) {
      setSyncState('error');
      setSyncError((e as Error)?.message || '同步失败');
      setPending(true);
      return local;
    }
  }, [saveLocal]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let local = emptyVault();
      try {
        const r = await fetch('/api/vault');
        const j = await r.json();
        if (j?.vault) local = j.vault as Vault;
      } catch { /* 接口不可用时使用空库 */ }

      let user: CloudUser | null = null;
      try {
        // 云端不可达时不能被这个探测卡住，否则首页会一直停在「正在恢复档案」
        user = await Promise.race([
          currentCloudUser(),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 6000)),
        ]);
      } catch { /* 云端不可达则保持离线 */ }
      if (cancelled) return;
      userRef.current = user;
      setCloudUser(user);

      const merged = user ? await reconcile(local) : local;
      if (cancelled) return;
      ref.current = merged;
      setVault(merged);
      setReady(true);
    })();
    return () => { cancelled = true; };
  }, [reconcile]);

  const pushSoon = useCallback((v: Vault) => {
    if (cloudTimer.current) clearTimeout(cloudTimer.current);
    cloudTimer.current = setTimeout(() => {
      if (!userRef.current) return;
      setSyncState('syncing');
      pushVault(v).then(() => {
        setSyncState('ok'); setSyncError(''); setPending(false);
        setLastSyncAt(new Date().toISOString());
      }).catch(e => {
        setSyncState('error'); setSyncError((e as Error)?.message || '同步失败');
        setPending(true);
      });
    }, 1500);
  }, []);

  const update = useCallback((fn: (v: Vault) => Vault) => {
    const raw = fn(ref.current);
    // 无变更时直接跳过，避免「读取到本地权益与 Vault 相同」也触发一次无意义的推送
    if (raw === ref.current) return;
    const next = snapshot(raw);
    ref.current = next;
    setVault(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void saveLocal(next); }, 600);
    pushSoon(next);
  }, [saveLocal, pushSoon]);

  const syncNow = useCallback(async () => {
    const merged = await reconcile(ref.current);
    ref.current = merged;
    setVault(merged);
  }, [reconcile]);

  const afterLogin = useCallback(async () => {
    let user: CloudUser | null = null;
    try { user = await currentCloudUser(); } catch { /* ignore */ }
    userRef.current = user;
    setCloudUser(user);
    const merged = await reconcile(ref.current);
    ref.current = merged;
    setVault(merged);
  }, [reconcile]);

  const afterLogout = useCallback(() => {
    userRef.current = null;
    setCloudUser(null);
    setSyncState('off');
    setSyncError('');
  }, []);

  return (
    <VaultContext.Provider value={{
      vault, ready, cloudUser, syncState, syncError, lastSyncAt, pending,
      update, syncNow, retrySync: syncNow, afterLogin, afterLogout,
    }}>
      {children}
    </VaultContext.Provider>
  );
}

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error('useVault 必须在 VaultProvider 内使用');
  return ctx;
}
