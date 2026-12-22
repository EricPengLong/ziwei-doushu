/**
 * 全站入口防护（Next.js 16 的 proxy，原 middleware）
 *
 * 站点目前是公网 8001 直连、纯 HTTP，前面没有可信反向代理：
 *  1. 任何客户端都能随手伪造 x-forwarded-for / x-real-ip。若服务端采信，
 *     所有限流、失败锁定、发信频率都能靠「每次换一个 IP」绕过。这里默认
 *     直接剥离这些头，并注入服务端认可的 x-zw-client-ip（直连时恒为 direct）。
 *     将来上 Nginx / Caddy 反代时，设置 TRUST_PROXY=1（以及可选的
 *     TRUST_PROXY_HOPS 表示反代层数），由反代覆盖 XFF 后取最右侧可信跳。
 *  2. 所有写请求做同源校验：浏览器跨站提交必带 Origin，与 Host 不一致即拒绝。
 *     不带 Origin 的 curl / 自检脚本仍放行，保持现有可用性。
 *  3. 保留 x-forwarded-host / x-forwarded-proto：端口映射 / 反代下的公开短链
 *     需要用它们生成正确的对外地址；但同源校验只看真实 Host，不采信它们。
 *
 * 安全响应头（CSP / nosniff / 点击劫持 / Referrer 等）在 next.config.js 统一配置。
 * 注意：本站点是 HTTP，绝不能下发 HSTS 或 upgrade-insecure-requests。
 */
import { NextRequest, NextResponse } from 'next/server';

const CLIENT_IP_HEADER = 'x-zw-client-ip';
const DIRECT_IP = 'direct';
const IP_SHAPE = /^[A-Za-z0-9.:_-]{1,64}$/;
/** 客户端可伪造、且会被服务端当作安全依据的头（直连模式一律剥离） */
const FORGEABLE = ['x-forwarded-for', 'x-real-ip', 'forwarded'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** 认证请求输出结构化溯源日志（只记元数据，不记 body / cookie / 令牌） */
const AUTH_LOG_PATH = /^\/api\/(auth(?:\/|$)|cloud\/auth(?:\/|$))/;

export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  // 原始转发链只用于日志溯源，绝不参与鉴权、限流或锁定判定
  const observedIp = (req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || '').slice(0, 120);
  // 无论客户端传什么，都先删掉同名头，再由本层重新注入可信值
  headers.delete(CLIENT_IP_HEADER);

  let ip = DIRECT_IP;
  if (process.env.TRUST_PROXY === '1') {
    const rawHops = Number(process.env.TRUST_PROXY_HOPS || 1);
    const hops = Math.max(1, Math.min(8, Number.isFinite(rawHops) ? rawHops : 1));
    const chain = (headers.get('x-forwarded-for') || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    const picked = chain.length >= hops
      ? chain[chain.length - hops]
      : (chain.at(-1) || headers.get('x-real-ip') || DIRECT_IP);
    const normalized = String(picked).trim().slice(0, 64);
    ip = IP_SHAPE.test(normalized) && normalized !== '@global' ? normalized : DIRECT_IP;
  } else {
    for (const h of FORGEABLE) headers.delete(h);
  }
  headers.set(CLIENT_IP_HEADER, ip);

  // 直连架构拿不到可信来源 IP（审计表里 ip 恒为 direct），认证请求至少留下
  // 时间 / 方法 / 路径 / UA / 原始转发链，出事时可用 docker logs 还原请求序列。
  // 精确按 IP 溯源仍需将来在反代层记 access log；此处值不可信，不用于任何安全判定。
  if (AUTH_LOG_PATH.test(req.nextUrl.pathname)) {
    console.log(JSON.stringify({
      t: new Date().toISOString(), ev: 'auth-request',
      m: req.method, p: req.nextUrl.pathname.slice(0, 96),
      trusted: ip, observed: observedIp,
      ua: (req.headers.get('user-agent') || '').slice(0, 160),
    }));
  }

  // 写操作同源校验：跨站表单 / fetch 会带攻击者域名的 Origin，拦在业务之前
  if (!SAFE_METHODS.has(req.method.toUpperCase())) {
    const source = req.headers.get('origin') || req.headers.get('referer');
    if (source) {
      let same = false;
      try {
        const from = new URL(source).host.toLowerCase();
        const host = (req.headers.get('host') || '').toLowerCase();
        same = !!host && from === host;
      } catch { same = false; }
      if (!same) {
        return new NextResponse(JSON.stringify({ error: '请求来源不合法' }), {
          status: 403,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }
  }

  return NextResponse.next({ request: { headers } });
}

export default proxy;

export const config = {
  // 静态资源不必过这一层，其余页面与全部 API 都过
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
