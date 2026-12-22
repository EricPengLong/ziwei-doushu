/**
 * 公开分享卡：MySQL zw_shares。
 * 免登录按 owner 生成短链；登录云同步后同一 token 关联 cloud_user_id，
 * 其他设备用同一个账号也能在「我的数据」看到并删除它。
 */
import crypto from 'node:crypto';
import { query, exec, sqlNow, isoTime } from './mysql';

export interface ShareRow {
  token: string;
  owner: string;
  title: string;
  chart_key: string;
  kind: string;
  snapshot: Record<string, unknown>;
  created_at: string;
  cloud_user_id?: string | null;
  owner_name?: string | null;
}

function parseJson(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>; }
  catch { return {}; }
}

function toRow(r: Record<string, any>): ShareRow {
  return {
    token: r.token,
    owner: r.owner,
    title: r.title,
    chart_key: r.chart_key || '',
    kind: r.kind || 'chart',
    snapshot: parseJson(r.snapshot),
    created_at: isoTime(r.created_at) || '',
    cloud_user_id: r.cloud_user_id || null,
    owner_name: r.owner_name || null,
  };
}

export async function createShare(input: {
  owner: string; title: string; chartKey: string; kind: string;
  snapshot: Record<string, unknown>;
  cloudUserId?: string | null; ownerName?: string | null;
}): Promise<ShareRow> {
  const token = crypto.randomBytes(6).toString('base64url');
  const now = sqlNow();
  await exec(
    `INSERT INTO zw_shares
     (token, owner, cloud_user_id, owner_name, title, chart_key, kind, snapshot, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [token, input.owner.slice(0, 80), input.cloudUserId || null, input.ownerName || null,
      input.title.slice(0, 120), input.chartKey.slice(0, 64), input.kind.slice(0, 24),
      JSON.stringify(input.snapshot), now],
  );
  // 最多保留 500 条，避免表无限增长
  await exec(
    `DELETE FROM zw_shares WHERE token NOT IN
     (SELECT token FROM (SELECT token FROM zw_shares ORDER BY created_at DESC LIMIT 500) t)`,
  );
  return {
    token, owner: input.owner.slice(0, 80), title: input.title.slice(0, 120),
    chart_key: input.chartKey.slice(0, 64), kind: input.kind.slice(0, 24),
    snapshot: input.snapshot, created_at: isoTime(now) || '',
    cloud_user_id: input.cloudUserId || null, owner_name: input.ownerName || null,
  };
}

export async function getShare(token: string): Promise<ShareRow | null> {
  const rows = await query('SELECT * FROM zw_shares WHERE token = ?', [token]);
  return rows[0] ? toRow(rows[0]) : null;
}

/** 只能删自己的分享；返回 false 表示不存在或不属于当前身份 */
export async function deleteShare(
  token: string, owner: string, cloudUserId?: string | null,
): Promise<boolean> {
  const rows = await query(
    `SELECT token FROM zw_shares WHERE token = ? AND (owner = ? OR cloud_user_id = ?)`,
    [token, owner, cloudUserId || '__none__'],
  );
  if (!rows.length) return false;
  await exec('DELETE FROM zw_shares WHERE token = ?', [token]);
  return true;
}

export async function listShares(owner: string, cloudUserId?: string | null): Promise<ShareRow[]> {
  const rows = cloudUserId
    ? await query(
      `SELECT * FROM zw_shares WHERE owner = ? OR cloud_user_id = ?
       ORDER BY created_at DESC LIMIT 20`, [owner, cloudUserId],
    )
    : await query(
      `SELECT * FROM zw_shares WHERE owner = ? ORDER BY created_at DESC LIMIT 20`, [owner],
    );
  return rows.map(r => toRow(r as Record<string, any>));
}

/** 把本机已生成的短链挂到云账号上（跨设备可见、可删） */
export async function attachCloudShare(
  token: string, cloudUserId: string, ownerName: string | null,
): Promise<void> {
  await exec(
    `UPDATE zw_shares SET cloud_user_id = ?, owner_name = ?
     WHERE token = ? AND (cloud_user_id IS NULL OR cloud_user_id = ?)`,
    [cloudUserId, (ownerName || '').slice(0, 64), token, cloudUserId],
  );
}

/**
 * 云端创建：别的设备生成的链接在本机数据库里可能没有副本，按 token 幂等 upsert。
 * 安全边界：ON DUPLICATE KEY UPDATE **绝不覆盖归属字段**（cloud_user_id / owner_name），
 * 否则登录任意账号即可用别人的 token 抢占分享卡、冒名展示并删除。
 * 归属是否允许挂载由路由层先查 getShare() 判定。
 */
export async function upsertCloudShare(input: {
  token: string; cloudUserId: string; ownerName: string | null;
  title: string; chartKey: string; kind: string; snapshot: Record<string, unknown>;
}): Promise<void> {
  await exec(
    `INSERT INTO zw_shares
     (token, owner, cloud_user_id, owner_name, title, chart_key, kind, snapshot, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       title = VALUES(title), chart_key = VALUES(chart_key),
       kind = VALUES(kind), snapshot = VALUES(snapshot)`,
    [input.token.slice(0, 32), `cloud:${input.cloudUserId}`.slice(0, 80), input.cloudUserId,
      (input.ownerName || '').slice(0, 64), input.title.slice(0, 120), input.chartKey.slice(0, 64),
      input.kind.slice(0, 24), JSON.stringify(input.snapshot), sqlNow()],
  );
  // 与 createShare 保持同一上限，避免客户端自造 token 绕过 500 条裁剪
  await exec(
    `DELETE FROM zw_shares WHERE token NOT IN
     (SELECT token FROM (SELECT token FROM zw_shares ORDER BY created_at DESC LIMIT 500) t)`,
  );
}

export async function listCloudShares(cloudUserId: string): Promise<ShareRow[]> {
  const rows = await query(
    'SELECT * FROM zw_shares WHERE cloud_user_id = ? ORDER BY created_at DESC LIMIT 20',
    [cloudUserId],
  );
  return rows.map(r => toRow(r as Record<string, any>));
}

export async function deleteCloudShare(token: string, cloudUserId: string): Promise<boolean> {
  const rows = await query(
    'SELECT token FROM zw_shares WHERE token = ? AND cloud_user_id = ?', [token, cloudUserId],
  );
  if (!rows.length) return false;
  await exec('DELETE FROM zw_shares WHERE token = ?', [token]);
  return true;
}

