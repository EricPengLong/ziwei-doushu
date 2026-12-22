'use client';

/**
 * 云同步前端客户端（自托管同源 API）
 *
 * 后端是本站自己的 MySQL zhiwei 库：/api/cloud/auth、/api/cloud/vault、
 * /api/cloud/share。因为全部同源，不再有第三方云 SDK 的 Origin 白名单限制，
 * 公网域名、局域网 IP、127.0.0.1 都能登录并跨设备同步。
 *
 * 客户端永远不发送 user_id：身份由 httpOnly 会话 cookie 在服务端判定。
 */
import type { Vault } from '@/lib/vault/types';

export interface CloudUser {
  id: string;
  email: string;
  name: string | null;
}

export interface ShareRecord {
  token: string;
  title: string;
  chart_key: string;
  kind: string;
  snapshot: Record<string, unknown>;
  owner_name?: string | null;
  created_at?: string;
}

export interface CloudStorageStatus {
  ok: boolean; database: string; error?: string;
  /** 以下明细只对运营看板开放，匿名接口不再返回，避免泄露 MySQL 主机 / 版本 / 表名 */
  host?: string; version?: string; tables?: string[];
}

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const r = await fetch(path, {
    ...init,
    cache: 'no-store',
    headers: { ...(init?.headers || {}) },
  });
  let body = null as T | null;
  try { body = await r.json() as T; } catch { /* 非 JSON 响应 */ }
  return { status: r.status, body: (body || {}) as T };
}

function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function fail(status: number, body: { error?: string }, fallback: string): never {
  throw new Error(body?.error || (status === 401 ? '请先登录云同步账号' : fallback));
}

/** 当前登录的云账号；未登录 / 会话过期返回 null */
export async function currentCloudUser(): Promise<CloudUser | null> {
  const { status, body } = await api<{ user: CloudUser | null }>('/api/cloud/auth');
  if (!status.toString().startsWith('2')) return null;
  return body.user || null;
}

export interface CaptchaInput { captchaId: string; captchaAnswer: string }

/** 注册或登录：邮箱 + 密码 + 一次性图形验证码；注册可附邮箱验证码 */
export async function cloudAuth(input: {
  action: 'register' | 'login';
  email: string;
  password: string;
  name?: string;
  emailCode?: string;
} & Partial<CaptchaInput>): Promise<CloudUser> {
  const { status, body } = await api<{ user?: CloudUser; error?: string }>(
    '/api/cloud/auth', postJson(input),
  );
  if (!status.toString().startsWith('2') || !body.user) {
    fail(status, body, '登录失败，请稍后再试');
  }
  return body.user!;
}

/** 发送 6 位邮箱验证码；必须先通过对应场景的图形验证码 */
export async function sendEmailCode(input: {
  email: string;
  purpose: 'register' | 'reset' | 'stepup';
  captchaId: string;
  captchaAnswer: string;
}): Promise<{ mode: 'smtp' | 'demo'; message: string; expiresIn: number; deliveryError?: string }> {
  const { status, body } = await api<{
    error?: string; mode?: 'smtp' | 'demo'; message?: string;
    expiresIn?: number; deliveryError?: string;
  }>('/api/auth/email-code', postJson(input));
  if (!status.toString().startsWith('2')) fail(status, body, '验证码发送失败');
  return {
    mode: body.mode || 'demo',
    message: body.message || '',
    expiresIn: body.expiresIn || 600,
    deliveryError: body.deliveryError,
  };
}

/** 忘记密码：邮箱验证码 + 图形验证码 + 新密码；成功后所有旧会话失效 */
export async function cloudResetPassword(input: {
  email: string;
  password: string;
  emailCode: string;
} & CaptchaInput): Promise<string> {
  const { status, body } = await api<{ error?: string; note?: string }>(
    '/api/cloud/auth', postJson({ action: 'reset', ...input }),
  );
  if (!status.toString().startsWith('2')) fail(status, body, '重置密码失败');
  return body.note || '密码已重置，请重新登录';
}

/** 登录 / 注册页面显示的验证方式与安全状态 */
export async function authSecurity(): Promise<{
  captchaRequired: boolean;
  emailCodeRequired: boolean;
  emailCodeMode: 'smtp' | 'demo';
  passwordRule: string;
  lockThreshold: number;
}> {
  const { body } = await api<{
    captchaRequired: boolean; emailCodeRequired: boolean;
    emailCodeMode: 'smtp' | 'demo'; passwordRule: string; lockThreshold: number;
  }>('/api/auth/security');
  return body;
}

export async function cloudSignOut(): Promise<void> {
  const { status, body } = await api<{ error?: string }>(
    '/api/cloud/auth', postJson({ action: 'logout' }),
  );
  if (!status.toString().startsWith('2')) fail(status, body, '退出失败');
}

/** 未登录返回 null；数据库不可达会抛错，由 VaultProvider 显示「待同步」 */
export async function pullVault(): Promise<Vault | null> {
  const { status, body } = await api<{ vault?: Vault; error?: string }>('/api/cloud/vault');
  if (status === 401) return null;
  if (!status.toString().startsWith('2')) fail(status, body, '拉取云端数据失败');
  return body.vault || null;
}

/** 推送本机 Vault；服务端会再次与远端幂等合并，返回合并后的完整快照 */
export async function pushVault(vault: Vault): Promise<Vault> {
  const { status, body } = await api<{ vault?: Vault; error?: string }>(
    '/api/cloud/vault', postJson({ vault }),
  );
  if (!status.toString().startsWith('2')) fail(status, body, '同步到云端失败');
  return body.vault || vault;
}

export async function createCloudShare(input: {
  token: string; title: string; chartKey?: string; kind?: string;
  snapshot: Record<string, unknown>;
}): Promise<void> {
  const { status, body } = await api<{ error?: string }>('/api/cloud/share', postJson(input));
  if (!status.toString().startsWith('2')) fail(status, body, '保存分享到云端失败');
}

/** 公开读：无需登录。404 返回 null，让 /s/[token] 回退到本地接口 */
export async function readCloudShare(token: string): Promise<ShareRecord | null> {
  const { status, body } = await api<{ share?: ShareRecord | null; error?: string }>(
    `/api/cloud/share?token=${encodeURIComponent(token)}`,
  );
  if (status === 404) return null;
  if (!status.toString().startsWith('2')) return null;
  return body.share || null;
}

export async function listCloudShares(): Promise<ShareRecord[]> {
  const { status, body } = await api<{ shares?: ShareRecord[] }>('/api/cloud/share');
  if (!status.toString().startsWith('2')) return [];
  return body.shares || [];
}

export async function deleteCloudShare(token: string): Promise<void> {
  const { status, body } = await api<{ error?: string }>(
    `/api/cloud/share?token=${encodeURIComponent(token)}`, { method: 'DELETE' },
  );
  if (!status.toString().startsWith('2')) fail(status, body, '删除云端分享失败');
}

/** 清空当前账号的云端资产行（账号与公开分享保留） */
export async function clearCloudVault(): Promise<void> {
  const { status, body } = await api<{ error?: string }>('/api/cloud/vault', { method: 'DELETE' });
  if (!status.toString().startsWith('2')) fail(status, body, '清空云端数据失败');
}

/** 彻底注销当前云账号（级联删除会话、云端资产与公开分享） */
export async function deleteCloudAccount(): Promise<void> {
  const { status, body } = await api<{ error?: string }>('/api/cloud/auth', { method: 'DELETE' });
  if (!status.toString().startsWith('2')) fail(status, body, '注销账号失败');
}

/** 供界面展示数据库状态 */
export async function cloudStorage(): Promise<CloudStorageStatus | null> {
  try {
    const { body } = await api<{ storage?: CloudStorageStatus }>('/api/cloud/auth');
    return body.storage || null;
  } catch { return null; }
}
