import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { COOKIE, newVisitorId, verifySession } from './store';
import { currentCloudSession, type CloudAccount } from './cloud-auth';
import { localUidForCloud } from './cloud-binding';

export interface RequestContext {
  vid: string;
  uid: string | null;
  owner: string;
  /** uid 由云账号懒绑定得来（没有真实本机账号会话） */
  viaCloud: boolean;
  /** 当前云账号；只要云会话有效就解析，与本机账号是否同时登录无关 */
  cloud: CloudAccount | null;
}

/**
 * 统一解析身份：登录用户按 u:<uid> 存，匿名访客按 v:<vid> 存。
 *
 * 优先级：本机账号会话 > 云同步账号会话 > 匿名访客。
 * 云账号登录时通过 zw_cloud_bindings 关联一个本机 uid，这样会员中心、
 * 模拟订单、每日配额、AI 权益闸门与命盘历史这些只认 uid 的功能也把它
 * 当作已登录用户。cloud 始终解析，方便分享卡等按云账号归属的功能在
 * 「两套账号同时在线」时也能拿到账号信息。
 * 首次访问会生成 vid 并写回 cookie，保证刷新后历史仍在。
 */
export async function requestContext(): Promise<{ ctx: RequestContext; resVisitor?: string }> {
  const jar = await cookies();
  const existing = jar.get(COOKIE.visitor)?.value;
  const vid = existing || newVisitorId();
  let uid = await verifySession(jar.get(COOKIE.session)?.value);
  let cloud: CloudAccount | null = null;
  let viaCloud = false;

  try {
    cloud = await currentCloudSession();
  } catch {
    cloud = null;
  }

  // 只有本机账号没登录时，才需要用云账号的影子 uid 顶上；
  // 双账号同时在线时保留本机 uid，避免本机会员权益突然「消失」。
  if (!uid && cloud) {
    try {
      const bound = await localUidForCloud(cloud, vid);
      if (bound) {
        uid = bound;
        viaCloud = true;
      }
    } catch {
      // 绑定失败时降级为匿名，不能让整个请求报错
    }
  }

  return {
    ctx: { vid, uid, owner: uid ? `u:${uid}` : `v:${vid}`, viaCloud, cloud },
    resVisitor: existing ? undefined : vid,
  };
}

export function attachVisitor(res: NextResponse, vid?: string) {
  if (!vid) return res;
  res.cookies.set(COOKIE.visitor, vid, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 86400,
  });
  return res;
}
