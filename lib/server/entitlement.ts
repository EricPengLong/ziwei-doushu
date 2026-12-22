/**
 * 统一权益判定（身份统一的关键一层）
 *
 * 会员状态存在 MySQL zw_users，权益快照放在 zw_local_vault / 云端 zw_cloud_meta，
 * 随命盘一起同步：A 设备开通 → 写进 Vault → 推云端 → B 设备登录同一账号
 * pull + mergeVault → 服务端门禁 resolveMember() 读到会员 → 13 维全文 / 配额立即生效。
 *
 * 说明：收银台为模拟流程，权益判定本就不具备防伪造意义。接真实支付后，
 * 应改由服务端凭订单与支付渠道凭证核验，不再采信客户端上传的快照。
 */
import { getVault } from './vault';
import { findUser, publicUser } from './store';
import type { EntitlementPlan, VaultEntitlement } from '@/lib/vault/types';

export async function vaultEntitlement(owner: string): Promise<VaultEntitlement | undefined> {
  return (await getVault(owner)).entitlement;
}

/** 所有服务端权益门禁统一走这里：Vault 有快照就以快照为准，否则回退数据库账户表。 */
export async function resolveMember(owner: string, uid: string | null): Promise<boolean> {
  const snapshot = await vaultEntitlement(owner);
  if (snapshot) {
    if (!snapshot.active) return false;
    if (!snapshot.expireAt) return true;
    const t = Date.parse(snapshot.expireAt);
    return Number.isNaN(t) ? true : t > Date.now();
  }
  return uid ? !!publicUser(await findUser(uid))?.memberActive : false;
}

/** 从数据库账户表生成一份最新权益快照（供开通/降级/支付成功后返回给前端写入 Vault）。 */
export async function freshEntitlementFromUser(uid: string): Promise<VaultEntitlement> {
  const u = publicUser(await findUser(uid));
  const active = !!u?.memberActive;
  return {
    active,
    plan: active ? ((u?.plan || 'month') as EntitlementPlan) : null,
    expireAt: active ? (u?.memberExpireAt ?? null) : null,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 供 GET /api/auth 等读接口返回。Vault 已有快照时直接返回它，
 * 避免账户表的免费状态把云端同步来的会员权益覆盖掉。
 */
export async function entitlementFor(
  owner: string, uid: string | null,
): Promise<VaultEntitlement | null> {
  const existing = await vaultEntitlement(owner);
  if (existing) return existing;
  return uid ? freshEntitlementFromUser(uid) : null;
}
