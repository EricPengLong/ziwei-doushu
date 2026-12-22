/**
 * 云端资产库读写（MySQL zhiwei）
 *
 * 三张表按账号隔离：zw_cloud_charts / zw_cloud_events / zw_cloud_meta。
 * 写入采用「读远端 → mergeVault 幂等合并 → 事务内整表替换」，
 * 两个设备同时改同一份档案时按 updatedAt 取新、事件按 id 去重，不会互相覆盖。
 */
import type { PoolConnection } from 'mysql2/promise';
import { db, query, exec } from './mysql';
import { emptyVault, type Vault, type VaultChart, type VaultEvent, type VaultEntitlement } from '@/lib/vault/types';

function parse<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) as T; } catch { return fallback; }
}

interface MetaPayload {
  points?: number;
  streak?: number;
  lastCheckin?: string;
  lastChartKey?: string;
  entitlement?: VaultEntitlement;
  updatedAt?: string;
}

export async function readCloudVault(userId: string): Promise<Vault> {
  const [charts, events, metaRows] = await Promise.all([
    query('SELECT chart_key, payload FROM zw_cloud_charts WHERE user_id = ?', [userId]),
    query(
      `SELECT payload FROM zw_cloud_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 300`,
      [userId],
    ),
    query('SELECT payload FROM zw_cloud_meta WHERE user_id = ?', [userId]),
  ]);

  const v = emptyVault();
  for (const r of charts) {
    const c = parse<VaultChart | null>(r.payload, null);
    if (c && c.birth) v.charts[String(r.chart_key)] = c;
  }
  v.events = events
    .map(r => parse<VaultEvent | null>(r.payload, null))
    .filter((e): e is VaultEvent => !!e && !!e.id);

  const meta = metaRows.length ? parse<MetaPayload>(metaRows[0].payload, {}) : {};
  v.points = Number(meta.points) || 0;
  v.streak = Number(meta.streak) || 0;
  v.lastCheckin = meta.lastCheckin;
  v.lastChartKey = meta.lastChartKey;
  v.entitlement = meta.entitlement;
  v.updatedAt = meta.updatedAt || new Date().toISOString();
  return v;
}

/** 把合并后的完整 Vault 原子写入（先删后插，始终以服务端合并结果为准） */
export async function writeCloudVault(userId: string, vault: Vault): Promise<void> {
  const p = await db();
  const conn: PoolConnection = await p.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query('DELETE FROM zw_cloud_charts WHERE user_id = ?', [userId]);
    await conn.query('DELETE FROM zw_cloud_events WHERE user_id = ?', [userId]);

    const chartRows = Object.values(vault.charts)
      .slice(0, 60)
      .map(c => [userId, String(c.key).slice(0, 64), JSON.stringify(c), String(c.updatedAt || '').slice(0, 40)]);
    if (chartRows.length) {
      await conn.query(
        `INSERT INTO zw_cloud_charts (user_id, chart_key, payload, updated_at) VALUES ?`,
        [chartRows],
      );
    }

    const eventRows = vault.events.slice(0, 300).map(e => [
      userId, String(e.id).slice(0, 64), JSON.stringify(e), String(e.at || '').slice(0, 40),
    ]);
    if (eventRows.length) {
      await conn.query(
        `INSERT INTO zw_cloud_events (user_id, event_key, payload, created_at) VALUES ?`,
        [eventRows],
      );
    }

    const meta: MetaPayload = {
      points: vault.points,
      streak: vault.streak,
      lastCheckin: vault.lastCheckin,
      lastChartKey: vault.lastChartKey,
      entitlement: vault.entitlement,
      updatedAt: vault.updatedAt,
    };
    await conn.query(
      `INSERT INTO zw_cloud_meta (user_id, payload, updated_at) VALUES (?,?,?)
       ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)`,
      [userId, JSON.stringify(meta), String(vault.updatedAt || '').slice(0, 40)],
    );

    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

/** 清空账号在云端的资产行（不动账号本身、不动公开分享） */
export async function clearCloudVault(userId: string): Promise<void> {
  await Promise.all([
    exec('DELETE FROM zw_cloud_charts WHERE user_id = ?', [userId]),
    exec('DELETE FROM zw_cloud_events WHERE user_id = ?', [userId]),
    exec('DELETE FROM zw_cloud_meta WHERE user_id = ?', [userId]),
  ]);
}
