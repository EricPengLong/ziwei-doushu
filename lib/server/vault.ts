/**
 * 服务端本地资产库：MySQL zw_local_vault，按 owner（登录 uid / 匿名 vid）隔离。
 * 免登录、刷新不丢；登录云同步后由 /api/cloud/vault 负责跨设备合并。
 */
import { query, exec, sqlNow } from './mysql';
import { emptyVault, type EntitlementPlan, type Vault, type VaultEntitlement } from '@/lib/vault/types';

export async function getVault(owner: string): Promise<Vault> {
  const rows = await query('SELECT vault FROM zw_local_vault WHERE owner = ?', [owner]);
  if (!rows.length) return emptyVault();
  try {
    const v = typeof rows[0].vault === 'string' ? JSON.parse(rows[0].vault) : rows[0].vault;
    return v && typeof v === 'object' && v.charts ? { ...emptyVault(), ...v } : emptyVault();
  } catch { return emptyVault(); }
}

/** 客户端整体替换（客户端为权威快照；跨设备冲突在云端接口按 mergeVault 合并） */
export async function putVault(owner: string, vault: Vault): Promise<Vault> {
  await exec(
    `INSERT INTO zw_local_vault (owner, vault, updated_at) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE vault = VALUES(vault), updated_at = VALUES(updated_at)`,
    [owner.slice(0, 80), JSON.stringify(vault), sqlNow()],
  );
  // 控制表体积：最多保留 200 个 owner
  await exec(
    `DELETE FROM zw_local_vault WHERE owner NOT IN
     (SELECT owner FROM (SELECT owner FROM zw_local_vault ORDER BY updated_at DESC LIMIT 200) t)`,
  );
  return vault;
}

/** 权益快照单独校验，避免客户端上传畸形套餐/超长日期 */
export function sanitizeEntitlement(input: unknown): VaultEntitlement | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const e = input as Partial<VaultEntitlement>;
  const plan = ['month', 'year', 'forever'].includes(String(e.plan))
    ? e.plan as EntitlementPlan : null;
  const expireAt = typeof e.expireAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(e.expireAt)
    ? e.expireAt.slice(0, 40) : null;
  return {
    active: !!e.active && !!plan,
    plan,
    expireAt,
    updatedAt: String(e.updatedAt || new Date().toISOString()).slice(0, 40),
  };
}

/** 校验并裁剪客户端上传的 vault，防御异常/恶意数据 */
export function sanitizeVault(input: unknown): Vault | null {
  if (!input || typeof input !== 'object') return null;
  const v = input as Partial<Vault>;
  if (!v.charts || typeof v.charts !== 'object' || Array.isArray(v.charts)) return null;
  if (!Array.isArray(v.events)) return null;

  const charts: Vault['charts'] = {};
  for (const [key, row] of Object.entries(v.charts).slice(0, 60)) {
    if (!row || typeof row !== 'object' || !row.birth || typeof row.birth.year !== 'number') continue;
    charts[key.slice(0, 64)] = {
      key: String(row.key || key).slice(0, 64),
      name: String(row.name || '').slice(0, 80),
      label: String(row.label || '').slice(0, 80),
      birth: row.birth,
      note: typeof row.note === 'string' ? row.note.slice(0, 500) : undefined,
      tags: Array.isArray(row.tags) ? row.tags.slice(0, 8).map(t => String(t).slice(0, 24)) : [],
      favorite: !!row.favorite,
      messages: (Array.isArray(row.messages) ? row.messages : []).slice(-40).map(m => ({
        role: m?.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: String(m?.content || '').slice(0, 12000),
        hidden: !!m?.hidden,
        at: String(m?.at || ''),
      })),
      fortunes: (Array.isArray(row.fortunes) ? row.fortunes : []).slice(-12).map(f => ({
        year: Number(f?.year) || 0,
        focus: String(f?.focus || 'all').slice(0, 20),
        text: String(f?.text || '').slice(0, 12000),
        at: String(f?.at || ''),
      })),
      lastOpenedAt: String(row.lastOpenedAt || ''),
      updatedAt: String(row.updatedAt || ''),
    };
  }

  const events = v.events.slice(0, 300).map(e => ({
    id: String(e?.id || '').slice(0, 64),
    kind: (['chart', 'ai', 'fortune', 'checkin', 'share', 'compat', 'feedback']
      .includes(String(e?.kind)) ? e!.kind : 'chart') as Vault['events'][number]['kind'],
    chartKey: e?.chartKey ? String(e.chartKey).slice(0, 64) : undefined,
    title: String(e?.title || '').slice(0, 120),
    detail: e?.detail ? String(e.detail).slice(0, 300) : undefined,
    day: e?.day ? String(e.day).slice(0, 10) : undefined,
    at: String(e?.at || ''),
    payload: e?.payload && typeof e.payload === 'object' ? e.payload : undefined,
  })).filter(e => e.id);

  return {
    charts,
    events,
    lastChartKey: v.lastChartKey ? String(v.lastChartKey).slice(0, 64) : undefined,
    points: Math.min(Math.max(Number(v.points) || 0, 0), 1_000_000),
    streak: Math.min(Math.max(Number(v.streak) || 0, 0), 3650),
    lastCheckin: v.lastCheckin ? String(v.lastCheckin).slice(0, 10) : undefined,
    entitlement: sanitizeEntitlement(v.entitlement),
    updatedAt: String(v.updatedAt || new Date().toISOString()).slice(0, 40),
  };
}
