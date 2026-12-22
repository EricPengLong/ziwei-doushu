/**
 * 云账号 ↔ 本机身份绑定。
 *
 * 站点历史上有两套账号：本机账号（zw_users，用户名+密码）与云同步账号
 * （zw_cloud_users，邮箱+验证码）。会员中心、模拟订单、每日配额、命盘历史
 * 等功能的身份都来自 zw_users.id（ctx.uid），云账号登录后此前一律被当作
 * 匿名访客，于是「明明登录了，会员中心却提示先登录」。
 *
 * 这里在服务端做一次性懒绑定：云账号首次访问任何接口时，为它创建一个
 * 影子本机账号并把 uid 返回给 requestContext。影子账号的密码是随机值，
 * 不能用用户名密码登录，也不影响原有的本机账号；跨设备登录同一个云账号
 * 会拿到同一个 uid，因此会员权益与配额也随账号走。
 */
import crypto from 'node:crypto';
import { query, exec, sqlNow } from './mysql';
import { mergeVisitorHistory } from './store';
import type { CloudAccount } from './cloud-auth';

/** 生成不与现有本机账号冲突的展示名 */
async function uniqueName(cloud: CloudAccount): Promise<string> {
  const base = (cloud.name?.trim() || cloud.email.split('@')[0] || '云用户').slice(0, 20);
  for (let i = 0; i < 8; i++) {
    const candidate = i === 0 ? base : `${base.slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`;
    const dup = await query('SELECT id FROM zw_users WHERE username_lc = ?', [candidate.toLowerCase()]);
    if (!dup.length) return candidate;
  }
  return `云用户-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 返回该云账号对应的本机 uid；首次调用会创建影子账号并合并匿名访客历史。
 * 数据库异常时返回 null（降级为匿名，不能因为绑定失败让整个站点报错）。
 */
export async function localUidForCloud(cloud: CloudAccount, vid?: string): Promise<string | null> {
  try {
    const rows = await query(
      `SELECT b.local_uid, u.id AS user_id FROM zw_cloud_bindings b
       LEFT JOIN zw_users u ON u.id = b.local_uid WHERE b.cloud_user_id = ?`,
      [cloud.id],
    );
    const bound = rows[0];
    if (bound?.local_uid && bound?.user_id) return String(bound.local_uid);
    // 绑定存在但影子账号被删过：清掉失效映射再重建
    if (bound?.local_uid) {
      await exec('DELETE FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloud.id]);
    }

    const uid = crypto.randomUUID();
    const name = await uniqueName(cloud);
    const salt = crypto.randomBytes(16).toString('hex');
    const now = sqlNow();
    await exec(
      `INSERT INTO zw_users
       (id, username, username_lc, salt, password_hash, member, plan, member_expire_at, created_at, updated_at)
       VALUES (?,?,?,?,?,0,NULL,NULL,?,?)`,
      [uid, name, name.toLowerCase(), salt,
        crypto.scryptSync(crypto.randomUUID(), salt, 64).toString('hex'), now, now],
    );
    // 并发首次访问时只允许一条绑定胜出
    await exec(
      `INSERT INTO zw_cloud_bindings (cloud_user_id, local_uid, created_at) VALUES (?,?,?)
       ON DUPLICATE KEY UPDATE local_uid = local_uid`,
      [cloud.id, uid, now],
    );
    const confirmed = await query(
      'SELECT local_uid FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloud.id],
    );
    const finalUid = String(confirmed[0]?.local_uid || uid);
    if (finalUid !== uid) await exec('DELETE FROM zw_users WHERE id = ?', [uid]);
    // 匿名期间排的盘仍需可见（Vault 另有 afterLogin 合并，这里补上 /api/history 那条链）
    if (vid) {
      try { await mergeVisitorHistory(vid, finalUid); } catch { /* 合并失败不影响登录 */ }
    }
    return finalUid;
  } catch {
    return null;
  }
}

/** 注销云账号时清理影子身份与其订单 / 历史，避免留下无法登录的孤儿账号 */
export async function removeCloudBinding(cloudUserId: string): Promise<void> {
  const rows = await query(
    'SELECT local_uid FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloudUserId],
  );
  const uid = rows[0] ? String(rows[0].local_uid) : '';
  if (uid) {
    await exec('DELETE FROM zw_orders WHERE uid = ?', [uid]);
    await exec('DELETE FROM zw_history WHERE owner = ?', [`u:${uid}`]);
    await exec('DELETE FROM zw_user_sessions WHERE user_id = ?', [uid]);
    await exec('DELETE FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloudUserId]);
    await exec('DELETE FROM zw_users WHERE id = ?', [uid]);
  }
}
