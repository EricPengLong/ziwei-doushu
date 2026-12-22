/**
 * 业务链路端到端回归（无需浏览器，直接打运行中的站点）
 *
 *   npm run e2e                        # 默认 http://localhost:8001（Docker 默认对外端口）
 *   E2E_BASE_URL=http://127.0.0.1:3000 npm run e2e
 *
 * 覆盖：页面可用性、Vault 往返与裁剪、会员权益门禁随 Vault 生效、
 * 公开分享的创建/读取/删除、分享页渲染、robots / sitemap，
 * MySQL 云账号注册/登录、设备 A/B 跨设备双向同步、会话与注销，
 * 以及全库化的本机登录会话、云账号与会员/订单身份打通、云账号的断语会员全文与每日配额按账号记账、
 * 排盘盘面快照、用户设置与数据库表清单，
 * 还有图形验证码缺失/错误/重放、弱口令、CSRF 与跨站写请求拦截、蜜罐、
 * 邮箱 OTP 与 3 分钟发码冷却、找回密码、连续失败锁定、认证审计落库、
 * 安全响应头与 HSTS 缺席、伪造转发头不产生限流桶 / 按 vid 分桶、运营看板鉴权、
 * 看板令牌与自检令牌分离 / 验证码无明文答案、
 * 匿名共享配额不可换 vid 重置、云分享不可被其他账号抢占、
 * 以及数据库账号必须是只授权 zhiwei.* 的最小权限专用账号等安全用例。
 * 自检用两枚独立令牌：ADMIN_TOKEN 读运营看板，E2E_PEEK_TOKEN 读取 .test 域名验证码明文。
 * 结束时会把 Vault 还原成运行前的快照，测试云账号与本机账号都会清理，不污染真实数据。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const BASE = (process.env.E2E_BASE_URL || 'http://localhost:8001').replace(/\/$/, '');
/** 运营看板令牌（只用于 /api/admin） */
const ADMIN_TOKEN = (() => {
  let raw = '';
  try { raw = readFileSync('.env.local', 'utf8'); } catch { /* 允许用环境变量传入 */ }
  return process.env.E2E_ADMIN_TOKEN || /^ADMIN_TOKEN=(.*)$/m.exec(raw)?.[1]?.trim() || '';
})();
/** 自检令牌：与看板令牌分离，只用于读取 .test 域名的一次性验证码明文 */
const PEEK_TOKEN = (() => {
  let raw = '';
  try { raw = readFileSync('.env.local', 'utf8'); } catch { /* 允许用环境变量传入 */ }
  return process.env.E2E_PEEK_TOKEN || /^E2E_PEEK_TOKEN=(.*)$/m.exec(raw)?.[1]?.trim() || '';
})();
const PEEK = { 'x-admin-token': ADMIN_TOKEN, 'x-zw-peek-token': PEEK_TOKEN };
let cookie = '';
const checks = [];
let failed = 0;

async function req(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(BASE + path, { ...opts, headers, redirect: 'manual' });
  const raw = r.headers.getSetCookie
    ? r.headers.getSetCookie()
    : [r.headers.get('set-cookie')].filter(Boolean);
  if (raw.length) {
    const jar = new Map(
      cookie.split('; ').filter(Boolean).map(x => {
        const i = x.indexOf('=');
        return [x.slice(0, i), x.slice(i + 1)];
      }),
    );
    for (const c of raw) {
      const kv = c.split(';')[0].trim();
      const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  return r;
}

async function json(path, opts) {
  const r = await req(path, opts);
  let body = null;
  try { body = await r.json(); } catch { /* 非 JSON 响应 */ }
  return { status: r.status, body };
}

function check(name, fn) {
  return Promise.resolve().then(fn).then(
    detail => {
      checks.push({ name, ok: true, detail: detail ?? '' });
      console.log(`  PASS  ${name}${detail ? ` · ${detail}` : ''}`);
    },
    e => {
      failed++;
      checks.push({ name, ok: false, error: e?.message || String(e) });
      console.log(`  FAIL  ${name} · ${e?.message || e}`);
    },
  );
}

const postJson = (path, body, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** 带管理令牌的写请求：仅用于让自检拿到演示模式下的验证码明文 */
const peekPost = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...PEEK },
  body: JSON.stringify(body),
});

/** 取一张图形验证码，返回可直接展开进认证请求体的字段 */
async function captcha(scene, device) {
  const call = device ? (p, o) => device.json(p, o) : json;
  const r = await call(`/api/auth/captcha?scene=${encodeURIComponent(scene)}`, { headers: PEEK });
  assert.equal(r.status, 200, `验证码签发失败：${JSON.stringify(r.body)}`);
  assert.ok(r.body.devAnswer, '自检需要在 .env.local 配置 E2E_PEEK_TOKEN');
  assert.ok(r.body.svg?.startsWith('<svg'), '应返回 SVG 图形验证码');
  return { captchaId: r.body.id, captchaAnswer: r.body.devAnswer };
}

/** 走完整的「图形验证码 → 邮箱验证码」链路，返回 6 位 OTP */
async function emailCode(email, purpose, device) {
  const cap = await captcha(`code:${purpose}`, device);
  const call = device ? (p, o) => device.json(p, o) : json;
  const r = await call('/api/auth/email-code', peekPost({ email, purpose, ...cap }));
  assert.equal(r.status, 200, `邮箱验证码发送失败：${JSON.stringify(r.body)}`);
  assert.ok(/^\d{6}$/.test(r.body.devCode || ''), '.test 保留域名应回显 6 位验证码给自检请求');
  return r.body.devCode;
}

/** 直连 MySQL 断言落库 / 清理测试数据 */
async function withDb(fn) {
  const mysql = (await import('mysql2/promise')).default;
  let raw = '';
  try { raw = readFileSync('.env.local', 'utf8'); } catch { /* 允许用环境变量 */ }
  const env = Object.fromEntries(raw.split(/\r?\n/)
    .filter(l => /^[A-Z_]+=/.test(l))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
  const conn = await mysql.createConnection({
    host: process.env.MYSQL_HOST || env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || env.MYSQL_PASSWORD || '',
    database: 'zhiwei',
  });
  try { return await fn(conn); } finally { await conn.end(); }
}

/** 独立 cookie 罐，用来模拟两台设备 */
function makeDevice() {
  let jar = '';
  const dreq = async (path, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (jar) headers.Cookie = jar;
    const r = await fetch(BASE + path, { ...opts, headers, redirect: 'manual' });
    const raw = r.headers.getSetCookie
      ? r.headers.getSetCookie()
      : [r.headers.get('set-cookie')].filter(Boolean);
    if (raw.length) {
      const m = new Map(jar.split('; ').filter(Boolean).map(x => {
        const i = x.indexOf('=');
        return [x.slice(0, i), x.slice(i + 1)];
      }));
      for (const c of raw) {
        const kv = c.split(';')[0].trim();
        const i = kv.indexOf('=');
        if (i > 0) m.set(kv.slice(0, i), kv.slice(i + 1));
      }
      jar = [...m].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    return r;
  };
  const djson = async (path, opts) => {
    const r = await dreq(path, opts);
    let body = null;
    try { body = await r.json(); } catch { /* 非 JSON 响应 */ }
    return { status: r.status, body };
  };
  return { req: dreq, json: djson };
}

const chartOf = (key, name) => ({
  key, name, label: name,
  birth: { year: 1990, month: 3, day: 8, hour: 2, gender: 'female' },
  messages: [], fortunes: [], note: '', tags: [], favorite: false,
  lastOpenedAt: '', updatedAt: new Date().toISOString(),
});
const vaultOf = (charts, events = []) => ({
  charts, events, points: 0, streak: 0, updatedAt: new Date().toISOString(),
});

console.log(`\n紫微命盘 E2E → ${BASE}\n`);
let originalVault = null;

// 两次 E2E（本机 / 公网）共用同一个来源 IP，先重置认证类限流窗口，避免互相叠加成 429。
// 只清认证相关 bucket，不碰排盘 / 分享等接口的计数。
// 邮箱验证码还有「同 IP 每小时 10 封」硬上限，计数直接来自 zw_email_codes；
// 历次自检 / mail:e2e / ui:check 留下的测试域名记录会一直占着这个配额，
// 所以这里一并清掉（只删测试域名，不碰真实用户的验证码记录），保证连续回归不误报。
await check('重置自检认证限流窗口', async () => {
  return withDb(async conn => {
    const [r] = await conn.execute(
      "DELETE FROM zw_rate_limits WHERE bucket LIKE 'cloud:auth%' OR bucket LIKE 'auth:%' OR bucket LIKE 'auth:captcha%'",
    );
    const [m] = await conn.execute(
      "DELETE FROM zw_email_codes WHERE email_lc LIKE '%@example.test' OR email_lc LIKE '%@fldubai.com' OR email_lc LIKE 'e2e_%' OR email_lc LIKE 'uicheck_%' OR email_lc LIKE 'smoke_%'",
    );
    return `清理 ${r.affectedRows} 个认证窗口 · ${m.affectedRows} 条历史测试发码记录`;
  });
});

await check('数据库账号为最小权限专用账号（不依赖 root）', async () => {
  return withDb(async conn => {
    const [u] = await conn.query('SELECT CURRENT_USER() AS u');
    const who = String(u[0]?.u || '');
    assert.ok(!/^root@/.test(who), `应用不应使用 root 连接数据库，当前为 ${who}`);
    const [g] = await conn.query('SHOW GRANTS FOR CURRENT_USER()');
    const grants = g.map(row => String(Object.values(row)[0]));
    assert.ok(grants.length >= 2, '应至少有 USAGE 与库级授权两条');
    assert.ok(
      grants.every(s => /GRANT USAGE ON \*\.\*/.test(s) || !/ ON \*\.\*/.test(s)),
      `不应持有 *.* 上的全局权限：${grants.join(' | ')}`,
    );
    assert.ok(
      grants.every(s => /GRANT USAGE ON \*\.\*|ON `zhiwei`\.\*/.test(s)),
      `授权范围不应包含其它库：${grants.join(' | ')}`,
    );
    return `账号 ${who} · ${grants.length} 条授权 · 仅 zhiwei.*`;
  });
});

await check('服务可达', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
});

await check('保存运行前 Vault 快照', async () => {
  const { status, body } = await json('/api/vault');
  assert.equal(status, 200);
  originalVault = body.vault;
  assert.ok(originalVault && typeof originalVault === 'object');
});

const pages = [
  '/', '/chart', '/mine', '/admin', '/privacy', '/terms', '/heming',
  '/knowledge', '/library', '/robots.txt', '/sitemap.xml',
];
for (const p of pages) {
  await check(`页面 ${p}`, async () => {
    const r = await req(p);
    assert.equal(r.status, 200, `期望 200，实际 ${r.status}`);
  });
}

await check('Vault 写入会员权益并读回', async () => {
  const vault = {
    charts: {
      'e2e-1990-03-08-02-female': {
        key: 'e2e-1990-03-08-02-female', name: 'E2E', label: '1990-03-08',
        birth: { year: 1990, month: 3, day: 8, hour: 2, gender: 'female' },
        note: '回归测试', tags: ['e2e'], favorite: true,
        messages: [], fortunes: [], lastOpenedAt: '', updatedAt: new Date().toISOString(),
      },
    },
    events: [{ id: 'e2e-evt-1', kind: 'checkin', title: 'E2E 足迹', at: new Date().toISOString() }],
    points: 42, streak: 3, lastChartKey: 'e2e-1990-03-08-02-female',
    entitlement: {
      active: true, plan: 'month', expireAt: null,
      updatedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  };
  const w = await json('/api/vault', postJson('/api/vault', { vault }));
  assert.equal(w.status, 200);
  const g = await json('/api/vault');
  assert.equal(g.status, 200);
  assert.equal(g.body.vault.points, 42);
  assert.equal(g.body.vault.entitlement.active, true);
  assert.equal(g.body.vault.entitlement.plan, 'month');
  assert.equal(Object.keys(g.body.vault.charts).length, 1);
  return '权益 / 档案 / 积分均读回';
});

await check('服务端权益门禁随 Vault 生效（会员）', async () => {
  const { status, body } = await json('/api/auth');
  assert.equal(status, 200);
  assert.equal(body.member, true, 'Vault 会员快照应让服务端判定为会员');
  assert.equal(body.entitlement.active, true);
});

await check('Vault 降级为免费后门禁同步撤销', async () => {
  const g = await json('/api/vault');
  const vault = {
    ...g.body.vault,
    entitlement: {
      active: false, plan: null, expireAt: null,
      updatedAt: new Date().toISOString(),
    },
  };
  const w = await json('/api/vault', postJson('/api/vault', { vault }));
  assert.equal(w.status, 200);
  const a = await json('/api/auth');
  assert.equal(a.body.member, false);
});

await check('Vault 超长文本被裁剪', async () => {
  const g = await json('/api/vault');
  const key = 'e2e-1990-03-08-02-female';
  const vault = JSON.parse(JSON.stringify(g.body.vault));
  vault.charts[key].note = 'x'.repeat(5000);
  await json('/api/vault', postJson('/api/vault', { vault }));
  const r = await json('/api/vault');
  assert.ok(r.body.vault.charts[key].note.length <= 500);
  return `note 裁剪为 ${r.body.vault.charts[key].note.length} 字`;
});

let token = '';
await check('分享列表接口', async () => {
  const { status, body } = await json('/api/share');
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.shares));
});

await check('创建公开分享', async () => {
  const { status, body } = await json('/api/share', postJson('/api/share', {
    title: 'E2E 命格卡', chartKey: 'e2e-1990-03-08-02-female', kind: 'chart',
    snapshot: { tags: ['稳局型'], summary: '端到端回归用', day: '2026-11-08', kind: 'chart' },
  }));
  assert.equal(status, 200);
  assert.ok(body.token && body.url);
  // 短链必须指向对外访问地址，不能回落到容器内部 3000 端口
  const urlOrigin = new URL(body.url).origin;
  assert.ok(
    urlOrigin === new URL(BASE).origin || !/localhost|127\.0\.0\.1/.test(urlOrigin),
    `短链来源错误：${body.url}`,
  );
  token = body.token;
  return body.token;
});

await check('端口映射 / 反代下短链按请求 Host 生成', async () => {
  const opts = postJson('/api/share', {
    title: 'E2E Host 校验', chartKey: 'e2e-host-check', kind: 'chart',
    snapshot: { tags: ['回归'], summary: '验证 X-Forwarded-Host', day: '2026-11-10' },
  });
  opts.headers = { ...opts.headers, 'x-forwarded-host': 'zw.example.com:8001' };
  const r = await req('/api/share', opts);
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.ok(
    b.url?.startsWith('http://zw.example.com:8001/s/'),
    `短链未使用请求 Host：${b.url}`,
  );
  await req(`/api/share?token=${b.token}`, { method: 'DELETE' });
  return b.url;
});

await check('读取分享内容', async () => {
  const { status, body } = await json(`/api/share?token=${token}`);
  assert.equal(status, 200);
  assert.equal(body.share.title, 'E2E 命格卡');
});

await check('公开分享页可渲染', async () => {
  const r = await req(`/s/${token}`);
  assert.equal(r.status, 200);
});

await check('删除自己的分享后链接失效', async () => {
  const d = await json(`/api/share?token=${token}`, { method: 'DELETE' });
  assert.equal(d.status, 200);
  assert.equal(d.body.deleted, true);
  const g = await json(`/api/share?token=${token}`);
  assert.equal(g.status, 404);
});

await check('非法分享码被拒绝', async () => {
  const g = await json('/api/share?token=bad!');
  assert.equal(g.status, 400);
});

await check('断语接口参数校验', async () => {
  const g = await json('/api/duanyu?key=9999-01-01-0-male');
  assert.equal(g.status, 400);
});

// ─── 自托管 MySQL 云同步：账号 + 设备 A/B 双向合并 + 会话安全 ───
const devA = makeDevice();
const devB = makeDevice();
const devC = makeDevice();
const cloudEmail = `e2e_${Date.now()}@example.test`;
const cloudPassword = 'test-pass-2026';
const keyA = 'e2e-cloud-a';
const keyB = 'e2e-cloud-b';

await check('匿名数据库状态已收敛、表清单仅看板可读', async () => {
  const { status, body } = await json('/api/cloud/auth');
  assert.equal(status, 200);
  assert.equal(body.storage?.ok, true, `数据库未连接：${body.storage?.error || body.error}`);
  assert.equal(body.storage.database, 'zhiwei');
  // 匿名接口只做 SELECT 1，不能回显 MySQL 主机 / 版本 / 表清单 / 行数：
  // 旧实现无限流且逐表 COUNT(*)，既泄露指纹又是单请求 DoS 入口。
  const leaked = ['host', 'version', 'tables', 'rows'].filter(k => k in (body.storage || {}));
  assert.deepEqual(leaked, [], `匿名接口泄露数据库指纹：${leaked.join(', ')}`);
  return '匿名仅返回连通性 · 表清单与行数只对持令牌看板开放';
});

// ─── 验证码与防攻击策略 ───
await check('安全配置与四张防护表就位', async () => {
  const { status, body } = await json('/api/auth/security');
  assert.equal(status, 200);
  assert.equal(body.captchaRequired, true);
  for (const t of ['zw_captcha', 'zw_email_codes', 'zw_auth_guard', 'zw_auth_audit']) {
    assert.ok(body.tables?.includes(t), `防护表缺失：${t}`);
  }
  return `邮箱验证码模式 ${body.emailCodeMode} · 锁定阈值 ${body.lockThreshold} 次`;
});

await check('安全响应头齐备且不影响纯 HTTP 站点', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  const h = r.headers;
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(h.get('referrer-policy'), 'strict-origin-when-cross-origin');
  const csp = h.get('content-security-policy') || '';
  assert.ok(csp.includes("default-src 'self'"), '缺少 CSP default-src');
  assert.ok(csp.includes("object-src 'none'") && csp.includes("frame-ancestors 'self'"), 'CSP 未挡住 object / 点击劫持');
  // 站点是纯 HTTP：加 HSTS 或升级指令会让浏览器强制跳 HTTPS，直接把站点打瘫
  assert.equal(h.get('strict-transport-security'), null, '纯 HTTP 站点不能下发 HSTS');
  assert.ok(!csp.includes('upgrade-insecure-requests'), 'CSP 不能强制升级到 HTTPS');
  return 'CSP / nosniff / 点击劫持 / Referrer 生效，HSTS 未启用';
});

await check('伪造转发头不能生成新的限流桶', async () => {
  const list = async () => withDb(async conn => {
    const [rows] = await conn.execute(
      "SELECT bucket FROM zw_rate_limits WHERE bucket LIKE 'auth:security:%'",
    );
    return rows.map(r => String(r.bucket));
  });
  await json('/api/auth/security', {
    headers: { 'x-forwarded-for': '198.51.100.77', 'x-zw-client-ip': '203.0.113.9' },
  });
  await json('/api/auth/security', {
    headers: { 'x-forwarded-for': '198.51.100.78', 'x-real-ip': '203.0.113.10' },
  });
  // 两个不同访客应落在各自的 vid 桶，而不是全站共用一个桶
  await fetch(`${BASE}/api/auth/security`, { headers: { Cookie: 'zw_vid=e2e_bucket_a' } });
  await fetch(`${BASE}/api/auth/security`, { headers: { Cookie: 'zw_vid=e2e_bucket_b' } });
  const buckets = await list();
  const forged = buckets.filter(b => /198\.51\.100|203\.0\.113/.test(b));
  assert.deepEqual(forged, [], `伪造 IP 竟然生成了独立限流桶：${forged.join(', ')}`);
  assert.ok(buckets.includes('auth:security:@global'), '站点级熔断桶缺失');
  assert.ok(
    buckets.every(b => /^auth:security:(?:@global|direct(?::[A-Za-z0-9_-]{1,48})?)$/.test(b)),
    `限流桶命名异常：${buckets.join(', ')}`,
  );
  assert.ok(
    buckets.includes('auth:security:direct:e2e_bucket_a')
      && buckets.includes('auth:security:direct:e2e_bucket_b'),
    '不同访客应落在独立限流桶（旧实现全站共用一个桶，单机即可打满）',
  );
  return '伪造头被忽略 · 按 vid 分桶 · 全站熔断桶独立生效';
});

await check('运营看板强制鉴权且只认请求头', async () => {
  assert.ok(ADMIN_TOKEN, '需要在 .env.local 配置 ADMIN_TOKEN');
  const anon = await json('/api/admin');
  assert.equal(anon.status, 401, '不带令牌不能读全量用户 / 订单数据');
  const viaUrl = await json(`/api/admin?token=${encodeURIComponent(ADMIN_TOKEN)}`);
  assert.equal(viaUrl.status, 401, '令牌放在 URL 里不应被接受（会进日志 / Referer）');
  const ok = await json('/api/admin', { headers: PEEK });
  assert.equal(ok.status, 200, '带 x-admin-token 应可读');
  assert.ok(ok.body.cards, '应返回看板数据');
  // 全库化表清单改从持令牌的运营看板校验，匿名接口不再下发这些指纹
  const rows = ok.body.storage?.rows || {};
  for (const t of [
    'zw_user_sessions', 'zw_chart_snapshots', 'zw_user_settings',
    'zw_reading_cache', 'zw_api_usage', 'zw_rate_limits',
  ]) {
    assert.ok(t in rows, `全库化新表缺失：${t}`);
  }
  return `匿名 401 · URL 令牌 401 · 请求头 200 · 看板可见 ${Object.keys(rows).length} 张表`;
});

await check('自检令牌与看板令牌分离、验证码不含明文答案', async () => {
  assert.ok(ADMIN_TOKEN && PEEK_TOKEN, '两枚令牌都要配置');
  assert.notEqual(ADMIN_TOKEN, PEEK_TOKEN, '两枚令牌不能相同');
  // 只带 ADMIN_TOKEN：不该能读验证码明文，否则泄露后配合找回密码即可接管任意账号
  const onlyAdmin = await json('/api/auth/captcha?scene=code:register', {
    headers: { 'x-admin-token': ADMIN_TOKEN },
  });
  assert.equal(onlyAdmin.status, 200);
  assert.ok(!onlyAdmin.body.devAnswer, 'ADMIN_TOKEN 不应能读取验证码明文');
  const withPeek = await json('/api/auth/captcha?scene=code:register', { headers: PEEK });
  assert.equal(withPeek.status, 200);
  assert.ok(withPeek.body.devAnswer, 'E2E_PEEK_TOKEN 应能读取自检明文');
  // 图形验证码答案不能再以 <text> 明文节点下发（解析 DOM 即可 100% 还原）
  assert.ok(!/<text[\s>]/i.test(withPeek.body.svg || ''), 'SVG 不应含可解析的明文 <text> 节点');
  assert.ok(/<rect/.test(withPeek.body.svg || ''), '验证码应由点阵图形绘制');
  return 'ADMIN_TOKEN 无 peek 权限 · 独立自检令牌可用 · SVG 无明文答案';
});

await check('跨站写请求被统一入口拦截', async () => {
  const r = await json('/api/settings', {
    ...postJson('/api/settings', { ui: {} }),
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
  });
  assert.equal(r.status, 403, '任何写接口带跨站 Origin 都应在入口被拒');
  return 'POST /api/settings 带跨站 Origin → 403';
});

await check('图形验证码缺失、错误与重放均被拒绝', async () => {
  const who = `e2e_cap_${Date.now()}@example.test`;
  const base = { action: 'login', email: who, password: 'test-pass-2026' };
  const none = await json('/api/cloud/auth', postJson('/api/cloud/auth', base));
  assert.equal(none.status, 400, '缺少验证码应被拒绝');

  const c = await captcha('cloud:login');
  const wrong = await json('/api/cloud/auth', postJson('/api/cloud/auth', {
    ...base, captchaId: c.captchaId, captchaAnswer: 'ZZZZ',
  }));
  assert.equal(wrong.status, 400, '错误答案应被拒绝');

  const right = await json('/api/cloud/auth', postJson('/api/cloud/auth', { ...base, ...c }));
  assert.equal(right.status, 401, '正确答案应通过验证码、由密码校验拒绝');

  const replay = await json('/api/cloud/auth', postJson('/api/cloud/auth', { ...base, ...c }));
  assert.equal(replay.status, 400, '一次性验证码不能重放');
  return '缺失 / 错误 / 重放 均被拦下';
});

await check('弱密码与常见口令被拒绝', async () => {
  for (const pw of ['123456', 'password', '12345678']) {
    const c = await captcha('cloud:register');
    const r = await json('/api/cloud/auth', postJson('/api/cloud/auth', {
      action: 'register', email: `e2e_weak_${Date.now()}@example.test`, password: pw, ...c,
    }));
    assert.equal(r.status, 400, `弱口令 ${pw} 应被拒绝`);
  }
  return '长度不足 / 无数字 / 常见弱口令 均被拒绝';
});

await check('CSRF 跨站来源被拒绝', async () => {
  const c = await captcha('cloud:login');
  const r = await json('/api/cloud/auth', {
    ...postJson('/api/cloud/auth', {
      action: 'login', email: 'e2e_csrf@example.test', password: 'test-pass-2026', ...c,
    }),
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
  });
  assert.equal(r.status, 403);
});

await check('蜜罐字段命中被静默拦截', async () => {
  const spam = `e2e_spam_${Date.now()}@example.test`;
  const r = await json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: spam, password: 'spam-pass-2026', website: 'http://spam.example',
  }));
  assert.equal(r.status, 200, '蜜罐不应暴露真实校验结果');
  await withDb(async conn => {
    const [rows] = await conn.execute('SELECT id FROM zw_cloud_users WHERE email_lc = ?', [spam]);
    assert.equal(rows.length, 0, '蜜罐请求不应真的创建账号');
  });
});

await check('未登录不能读取云端资产', async () => {
  const g = await devC.json('/api/cloud/vault');
  assert.equal(g.status, 401);
  const p = await devC.json('/api/cloud/vault', postJson('/api/cloud/vault', { vault: vaultOf({}) }));
  assert.equal(p.status, 401);
});

await check('设备 A 注册云账号', async () => {
  // 发信通道开启后注册强制邮箱验证码；测试邮箱域名无 MX，服务端会按邮箱维度
  // 降级为图形验证码兜底，但这里仍显式带上 OTP，覆盖真实注册链路。
  const code = await emailCode(cloudEmail, 'register', devA);
  const cap = await captcha('cloud:register', devA);
  const r = await devA.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: cloudEmail, password: cloudPassword,
    name: 'E2E 设备A', emailCode: code, ...cap,
  }));
  assert.equal(r.status, 200, `注册失败：${JSON.stringify(r.body)}`);
  assert.equal(r.body.user?.email, cloudEmail);
  // 清掉发码冷却后再取一枚有效 OTP，确保重复邮箱用例走到「邮箱已注册」分支
  await withDb(async conn => {
    await conn.execute('DELETE FROM zw_email_codes WHERE email_lc = ?', [cloudEmail]);
  });
  const code2 = await emailCode(cloudEmail, 'register', devC);
  const cap2 = await captcha('cloud:register', devC);
  const dup = await devC.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: cloudEmail, password: cloudPassword, emailCode: code2, ...cap2,
  }));
  assert.equal(dup.status, 409, '重复邮箱应被拒绝');
  return cloudEmail;
});

await check('云账号登录后会员中心 / 订单识别为已登录', async () => {
  const a = await devA.json('/api/auth');
  assert.equal(a.status, 200);
  assert.equal(a.body.accountType, 'cloud', '应识别为云同步账号');
  assert.ok(a.body.user, '云账号在 /api/auth 必须返回已登录用户（否则会员中心会提示先登录）');
  assert.equal(a.body.user.username, 'E2E 设备A', '账户弹窗应显示云账号昵称');
  assert.equal(a.body.cloudAccount?.email, cloudEmail);
  const o = await devA.json('/api/orders');
  assert.equal(o.status, 200);
  assert.ok(o.body.user, '订单接口不应把云账号当作匿名访客');
  assert.ok(Array.isArray(o.body.orders));
  const [rows] = await withDb(async conn => conn.execute(
    'SELECT local_uid FROM zw_cloud_bindings WHERE cloud_user_id = (SELECT id FROM zw_cloud_users WHERE email_lc = ?)',
    [cloudEmail],
  ));
  assert.equal(rows.length, 1, '应为云账号生成唯一绑定');
  return `uid=${a.body.user.id.slice(0, 8)} · 套餐 ${o.body.plans?.length || 0} 个`;
});

await check('云账号可领取并取消体验权益', async () => {
  const up = await devA.json('/api/auth', postJson('/api/auth', { action: 'upgrade' }));
  assert.equal(up.status, 200, `领取失败：${JSON.stringify(up.body)}`);
  assert.equal(up.body.user?.memberActive, true);
  const down = await devA.json('/api/auth', postJson('/api/auth', { action: 'downgrade' }));
  assert.equal(down.status, 200, `取消失败：${JSON.stringify(down.body)}`);
  assert.equal(down.body.user?.memberActive, false);
  return 'upgrade / downgrade 均生效并已还原';
});

await check('云账号的断语权益与每日配额按登录身份计算', async () => {
  const up = await devA.json('/api/auth', postJson('/api/auth', { action: 'upgrade' }));
  assert.equal(up.status, 200, '领取体验权益失败');
  try {
    const before = (await devA.json('/api/auth')).body.usage?.duanyu || 0;
    const g = await devA.json('/api/duanyu?key=1990-03-08-2-female');
    assert.equal(g.status, 200, `断语读取失败：${JSON.stringify(g.body)}`);
    // /api/duanyu 以前只认本机账号会话：云账号会员会被当成匿名访客，
    // 拿到的是 3 维试读版，且每日用量记在 v:<vid> 而不是账号上。
    assert.equal(g.body.member, true, '云账号会员应拿到 13 维全文');
    assert.deepEqual(g.body.lockedTopics, [], '云账号会员不应被裁剪断语');
    const after = (await devA.json('/api/auth')).body.usage?.duanyu || 0;
    assert.ok(after > before, `配额必须记在云账号身份下（${before} → ${after}）`);
    return `会员全文生效 · 用量 ${before} → ${after}`;
  } finally {
    await devA.json('/api/auth', postJson('/api/auth', { action: 'downgrade' }));
  }
});

await check('云账号的 AI 权益闸门按登录身份与会员状态放行', async () => {
  const uid = (await devA.json('/api/auth')).body.user?.id;
  assert.ok(uid, '云账号应先完成影子身份绑定');
  const owner = `u:${uid}`;
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  // 故意传无效命盘：gate() 放行后会立刻 400，不会真的调用模型、也不记账
  const bad = { chart: null, messages: [{ role: 'user', content: 'hi' }] };
  try {
    // 把该云账号的免费额度打满；若 gate() 仍按匿名访客算 owner，就不会拦截
    await withDb(conn => conn.execute(
      'INSERT INTO zw_api_usage (`day`, owner, scope, total, errors, updated_at) VALUES (?,?,?,5,0,NOW(3)) ON DUPLICATE KEY UPDATE total = 5',
      [day, owner, 'interpret'],
    ));
    const free = await devA.json('/api/interpret', postJson('/api/interpret', bad));
    assert.equal(free.status, 429, `免费额度用尽应被拦截：${JSON.stringify(free.body)}`);
    assert.equal(free.body.upgrade, true, '应提示开通会员');
    const up = await devA.json('/api/auth', postJson('/api/auth', { action: 'upgrade' }));
    assert.equal(up.status, 200, '领取体验权益失败');
    const vip = await devA.json('/api/interpret', postJson('/api/interpret', bad));
    assert.equal(vip.status, 400, `会员应放行到参数校验：${JSON.stringify(vip.body)}`);
    assert.ok(!vip.body.quota, '会员不应再收到配额拦截');
    return '免费 5/5 拦截 · 会员额度放行';
  } finally {
    await devA.json('/api/auth', postJson('/api/auth', { action: 'downgrade' }));
    await withDb(conn => conn.execute(
      "DELETE FROM zw_api_usage WHERE `day` = ? AND owner = ? AND scope = 'interpret'", [day, owner],
    ));
  }
});

await check('匿名共享配额：丢弃 cookie 换 vid 也不能重置额度', async () => {
  const anonA = makeDevice();
  const anonB = makeDevice();
  // 故意传无效命盘：gate() 放行后立刻 400，不消耗真实模型额度
  const probe = () => postJson('/api/interpret', { chart: { palaces: [] }, messages: [] });
  const before = await anonA.json('/api/interpret', probe());
  assert.equal(before.status, 400, '正常匿名请求应能进入参数校验');
  try {
    // 打满匿名共享池；若配额仍按 v:<vid> 计，换新 cookie 就能绕过。
    // 日期用 Node 本地日（东八区），与服务端 dayKey() 同口径；SQL 的 DATE(NOW()) 是 UTC，零点后会差一天。
    const now = new Date(), p2 = n => String(n).padStart(2, '0');
    const localDay = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
    await withDb(conn => conn.execute(
      "INSERT INTO zw_api_usage (`day`, owner, scope, total, errors, updated_at) VALUES (?, '__anon__', 'interpret', 999, 0, NOW(3)) ON DUPLICATE KEY UPDATE total = 999",
      [localDay],
    ));
    const a = await anonA.json('/api/interpret', probe());
    const b = await anonB.json('/api/interpret', probe()); // 全新 vid
    assert.equal(a.status, 429, `共享池打满后应被拦下：${JSON.stringify(a.body)}`);
    assert.equal(b.status, 429, '换一个 vid 也不能重置匿名额度');
    assert.match(String(a.body?.error), /站点试用额度/, '应引导登录而非只提示开通会员');
    return '共享池 999/50 拦截 · 新 vid 同样 429';
  } finally {
    await withDb(conn => conn.execute(
      "DELETE FROM zw_api_usage WHERE owner = '__anon__' AND scope = 'interpret'",
    ));
  }
});

await check('错误密码被拒绝', async () => {
  const cap = await captcha('cloud:login', devC);
  const r = await devC.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: cloudEmail, password: 'wrong-password', ...cap,
  }));
  assert.equal(r.status, 401);
});

await check('设备 A 推送档案到数据库', async () => {
  const v = vaultOf(
    { [keyA]: chartOf(keyA, '设备A的盘') },
    [{ id: 'e2e-cloud-evt-a', kind: 'checkin', title: 'A 签到', at: new Date().toISOString() }],
  );
  const r = await devA.json('/api/cloud/vault', postJson('/api/cloud/vault', { vault: v }));
  assert.equal(r.status, 200, `推送失败：${JSON.stringify(r.body)}`);
  assert.ok(r.body.vault?.charts?.[keyA], '回包应包含设备 A 的档案');
});

await check('设备 B 登录同一账号并读到 A 的档案', async () => {
  const cap = await captcha('cloud:login', devB);
  const l = await devB.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: cloudEmail, password: cloudPassword, ...cap,
  }));
  assert.equal(l.status, 200, `登录失败：${JSON.stringify(l.body)}`);
  const g = await devB.json('/api/cloud/vault');
  assert.equal(g.status, 200);
  assert.ok(g.body.vault?.charts?.[keyA], '设备 B 应读到设备 A 写入的档案');
  return `${Object.keys(g.body.vault.charts).length} 张盘`;
});

await check('设备 B 写入自己的档案，服务端幂等合并', async () => {
  // 故意只带 B 的档案，验证服务端会把库里 A 的档案一起合并回来
  const v = vaultOf(
    { [keyB]: chartOf(keyB, '设备B的盘') },
    [{ id: 'e2e-cloud-evt-b', kind: 'share', title: 'B 分享', at: new Date().toISOString() }],
  );
  const r = await devB.json('/api/cloud/vault', postJson('/api/cloud/vault', { vault: v }));
  assert.equal(r.status, 200);
  assert.ok(r.body.vault?.charts?.[keyA], 'A 的档案不能被 B 的快照覆盖');
  assert.ok(r.body.vault?.charts?.[keyB], 'B 的档案应写入');
  assert.equal(r.body.vault.events.length, 2, '事件按 id 去重后应为 2 条');
  return `合并后 ${Object.keys(r.body.vault.charts).length} 张盘 / ${r.body.vault.events.length} 条足迹`;
});

await check('设备 A 反向同步拿到 B 的档案', async () => {
  const g = await devA.json('/api/cloud/vault');
  assert.equal(g.status, 200);
  assert.ok(g.body.vault?.charts?.[keyB], '设备 A 应读到设备 B 新增的档案');
  assert.ok(g.body.vault?.charts?.[keyA]);
  return `A 现有 ${Object.keys(g.body.vault.charts).length} 张盘`;
});

let cloudShareToken = '';
await check('公开分享跨设备可读', async () => {
  const s = await devA.json('/api/share', postJson('/api/share', {
    title: 'E2E 云分享卡', chartKey: keyA, kind: 'chart',
    snapshot: { tags: ['云同步'], summary: '跨设备可读', day: '2026-11-11' },
  }));
  assert.equal(s.status, 200);
  cloudShareToken = s.body.token;
  const up = await devA.json('/api/cloud/share', postJson('/api/cloud/share', {
    token: cloudShareToken, title: 'E2E 云分享卡', chartKey: keyA, kind: 'chart',
    snapshot: { tags: ['云同步'], summary: '跨设备可读', day: '2026-11-11' },
  }));
  assert.equal(up.status, 200, `挂载云端失败：${JSON.stringify(up.body)}`);
  const g = await devB.json(`/api/cloud/share?token=${cloudShareToken}`);
  assert.equal(g.status, 200);
  assert.equal(g.body.share?.title, 'E2E 云分享卡');
  const page = await devC.req(`/s/${cloudShareToken}`);
  assert.equal(page.status, 200, '未登录访客也应能打开分享页');
});

await check('设备 B 删除自己账号下的分享', async () => {
  const d = await devB.json(`/api/cloud/share?token=${cloudShareToken}`, { method: 'DELETE' });
  assert.equal(d.status, 200);
  assert.equal(d.body.deleted, true);
  const g = await devC.json(`/api/share?token=${cloudShareToken}`);
  assert.equal(g.status, 404);
});

await check('云分享不可被其他账号抢占或删除', async () => {
  const token = `e2eov${Date.now().toString(36)}`;
  const made = await devA.json('/api/cloud/share', postJson('/api/cloud/share', {
    token, title: '原主人的盘', snapshot: { owner: 'A' },
  }));
  assert.equal(made.status, 200, `创建分享失败：${JSON.stringify(made.body)}`);
  // 把归属改成另一个账号，模拟「登录用户拿到了别人的分享码」
  await withDb(async conn => {
    await conn.execute(
      'UPDATE zw_shares SET cloud_user_id = ?, owner_name = ? WHERE token = ?',
      ['00000000-0000-4000-8000-000000000001', '别人', token],
    );
  });
  const takeover = await devA.json('/api/cloud/share', postJson('/api/cloud/share', {
    token, title: '被篡改', snapshot: { owner: 'B' },
  }));
  assert.equal(takeover.status, 409, '不能用指定 token 的 upsert 抢走他人分享卡');
  const del = await devA.json(`/api/cloud/share?token=${token}`, { method: 'DELETE' });
  assert.equal(del.status, 404, '不能删除他人分享');
  const read = await json(`/api/cloud/share?token=${token}`);
  assert.equal(read.status, 200);
  assert.equal(read.body.share?.title, '原主人的盘', '他人分享内容不能被改写');
  await withDb(async conn => {
    await conn.execute('DELETE FROM zw_shares WHERE token = ?', [token]);
  });
  return '抢占 409 · 删除 404 · 原内容保持不变';
});

await check('设备 A 退出后会话立即失效', async () => {
  const o = await devA.json('/api/cloud/auth', postJson('/api/cloud/auth', { action: 'logout' }));
  assert.equal(o.status, 200);
  const g = await devA.json('/api/cloud/vault');
  assert.equal(g.status, 401);
});

await check('注销云账号后数据不再可访问', async () => {
  const d = await devB.json('/api/cloud/auth', { method: 'DELETE' });
  assert.equal(d.status, 200, `注销失败：${JSON.stringify(d.body)}`);
  const g = await devB.json('/api/cloud/vault');
  assert.equal(g.status, 401);
  const cap = await captcha('cloud:login', devB);
  const again = await devB.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: cloudEmail, password: cloudPassword, ...cap,
  }));
  assert.equal(again.status, 401, '账号删除后应无法再登录');
});

// ─── 发码冷却：服务端 3 分钟窗口要与前端「3 分钟重发倒计时」一致 ───
await check('发码 3 分钟冷却：重发被拒、retryAfter≈180、注册/找回独立计时', async () => {
  const devCool = makeDevice();
  const mail = `e2e_cool_${Date.now()}@example.test`;
  await emailCode(mail, 'register', devCool);

  const capAgain = await captcha('code:register', devCool);
  const again = await devCool.json('/api/auth/email-code', peekPost({
    email: mail, purpose: 'register', ...capAgain,
  }));
  assert.equal(again.status, 429, '3 分钟冷却期内重复发码应返回 429');
  assert.ok(Number(again.body.retryAfter) >= 170 && Number(again.body.retryAfter) <= 180,
    `retryAfter 应约为 180 秒，实际 ${again.body.retryAfter}`);
  assert.match(String(again.body.error), /3 分钟/, '错误文案应明确提示 3 分钟');

  // 前端注册 / 找回密码两个标签各自倒计时，服务端冷却也按用途隔离
  const capReset = await captcha('code:reset', devCool);
  const reset = await devCool.json('/api/auth/email-code', peekPost({
    email: mail, purpose: 'reset', ...capReset,
  }));
  assert.equal(reset.status, 200, '注册与找回密码应各自独立计时');

  await withDb(async conn => {
    await conn.execute('DELETE FROM zw_email_codes WHERE email_lc = ?', [mail]);
  });
  return '重复发码 429 · retryAfter≈180 · 注册/找回独立计时';
});

// ─── 邮箱验证码（OTP）与找回密码 ───
await check('邮箱验证码签发落库、校验与防重放', async () => {
  const devOtp = makeDevice();
  const mail = `e2e_otp_${Date.now()}@example.test`;
  const pass = 'otp-pass-2026';
  const code = await emailCode(mail, 'register', devOtp);
  await withDb(async conn => {
    const [rows] = await conn.execute(
      'SELECT code_hash, purpose, consumed FROM zw_email_codes WHERE email_lc = ?', [mail],
    );
    assert.equal(rows.length, 1, '验证码应落库');
    assert.equal(rows[0].purpose, 'register');
    assert.notEqual(rows[0].code_hash, code, '库里不能存验证码明文');
  });

  const capBad = await captcha('cloud:register', devOtp);
  const bad = await devOtp.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: mail, password: pass, emailCode: '000000', ...capBad,
  }));
  assert.equal(bad.status, 400, '错误邮箱验证码应被拒绝');

  const capOk = await captcha('cloud:register', devOtp);
  const reg = await devOtp.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: mail, password: pass, emailCode: code, ...capOk,
  }));
  assert.equal(reg.status, 200, `带邮箱验证码注册失败：${JSON.stringify(reg.body)}`);

  // 同一个 OTP 换个邮箱再用：绑定邮箱 + 已消费，必须失败
  const capReplay = await captcha('cloud:register', devC);
  const replay = await devC.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'register', email: `e2e_otp2_${Date.now()}@example.test`, password: pass,
    emailCode: code, ...capReplay,
  }));
  assert.equal(replay.status, 400, '邮箱验证码不能跨邮箱重放');

  // 找回密码：新 OTP → 重置 → 旧密码失效 / 新密码可用
  const resetCode = await emailCode(mail, 'reset', devOtp);
  const capReset = await captcha('cloud:reset', devOtp);
  const rst = await devOtp.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'reset', email: mail, password: 'new-pass-2026', emailCode: resetCode, ...capReset,
  }));
  assert.equal(rst.status, 200, `找回密码失败：${JSON.stringify(rst.body)}`);

  const capOld = await captcha('cloud:login', devC);
  const oldLogin = await devC.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: mail, password: pass, ...capOld,
  }));
  assert.equal(oldLogin.status, 401, '旧密码应立即失效');

  const capNew = await captcha('cloud:login', devOtp);
  const newLogin = await devOtp.json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: mail, password: 'new-pass-2026', ...capNew,
  }));
  assert.equal(newLogin.status, 200, '新密码应能登录');
  const del = await devOtp.json('/api/cloud/auth', { method: 'DELETE' });
  assert.equal(del.status, 200, '测试账号应能注销');
  return 'OTP 落库 / 校验 / 防重放 / 找回密码 全通过';
});

// ─── 全库化：登录会话 / 排盘盘面 / 用户设置 ───
const devLocal = makeDevice();
const localUser = `e2elocal${Date.now().toString().slice(-8)}`;

/** 清理 E2E 注册的本机账号（会话行由外键级联删除），不污染真实用户表 */
async function cleanupLocalAccounts() {
  try {
    const fs = await import('node:fs/promises');
    const mysql = (await import('mysql2/promise')).default;
    const raw = await fs.readFile('.env.local', 'utf8').catch(() => '');
    const env = Object.fromEntries(raw.split(/\r?\n/)
      .filter(l => /^[A-Z_]+=/.test(l))
      .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
    const conn = await mysql.createConnection({
      host: process.env.MYSQL_HOST || env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || env.MYSQL_PASSWORD || '',
      database: 'zhiwei',
    });
    await conn.execute("DELETE FROM zw_users WHERE username_lc LIKE 'e2elocal%'");
    await conn.end();
  } catch (e) {
    console.log(`  (本机测试账号清理跳过：${e?.message || e})`);
  }
}

await check('本机账号注册后数据库会话生效', async () => {
  const cap = await captcha('local:register', devLocal);
  const r = await devLocal.json('/api/auth', postJson('/api/auth', {
    action: 'register', username: localUser, password: 'e2e-pass-2026', ...cap,
  }));
  assert.equal(r.status, 200, `注册失败：${JSON.stringify(r.body)}`);
  assert.equal(r.body.user?.username, localUser);
  const me = await devLocal.json('/api/auth');
  assert.equal(me.body.user?.username, localUser, '数据库会话未生效');
  assert.equal(me.body.accountType, 'local', '本机账号不能被识别成云账号影子身份');
  return localUser;
});

await check('本机账号退出后数据库会话立即失效', async () => {
  const o = await devLocal.json('/api/auth', postJson('/api/auth', { action: 'logout' }));
  assert.equal(o.status, 200);
  const me = await devLocal.json('/api/auth');
  assert.equal(me.body.user, null);
});

await check('排盘完整盘面写入数据库并读回', async () => {
  const w = await json('/api/chart', postJson('/api/chart', {
    key: 'e2e-snapshot',
    birth: { year: 1990, month: 3, day: 8, hour: 2, gender: 'female' },
    chart: { palaces: [{ index: 0, name: '命宫' }], birthInfo: { year: 1990 } },
    school: { bs: 'XD2' },
  }));
  assert.equal(w.status, 200, `写入失败：${JSON.stringify(w.body)}`);
  const g = await json('/api/chart?k=e2e-snapshot');
  assert.equal(g.status, 200);
  assert.equal(g.body.snapshot.key, 'e2e-snapshot');
  assert.equal(g.body.snapshot.chart.palaces.length, 1);
  assert.equal(g.body.snapshot.school.bs, 'XD2');
});

await check('盘面快照参数校验与按 key 隔离', async () => {
  const bad = await json('/api/chart', postJson('/api/chart', { key: 'bad', birth: {}, chart: {} }));
  assert.equal(bad.status, 400);
  const missing = await json('/api/chart?k=not-exist');
  assert.equal(missing.status, 404);
});

await check('删除盘面快照后立即失效', async () => {
  const d = await json('/api/chart?k=e2e-snapshot', { method: 'DELETE' });
  assert.equal(d.status, 200);
  const g = await json('/api/chart?k=e2e-snapshot');
  assert.equal(g.status, 404);
});

await check('用户设置写入数据库并按键增量合并', async () => {
  const a = await json('/api/settings', postJson('/api/settings', { ui: { announcement_seen_test: true } }));
  assert.equal(a.status, 200);
  const b = await json('/api/settings', postJson('/api/settings', {
    schoolConfig: { leapMonth: 'next-month' }, ui: { panel_open: 1 },
  }));
  assert.equal(b.status, 200);
  const g = await json('/api/settings');
  assert.equal(g.body.ui.announcement_seen_test, true);
  assert.equal(g.body.ui.panel_open, 1);
  assert.equal(g.body.schoolConfig.leapMonth, 'next-month');
});

await check('清空用户设置后回落为空', async () => {
  const d = await json('/api/settings', { method: 'DELETE' });
  assert.equal(d.status, 200);
  const g = await json('/api/settings');
  assert.deepEqual(g.body.schoolConfig, {});
  assert.deepEqual(g.body.ui, {});
});

await check('连续错误密码触发账号锁定与指数退避', async () => {
  const victim = `e2e_lock_${Date.now()}@example.test`;
  for (let i = 0; i < 5; i++) {
    const cap = await captcha('cloud:login');
    const r = await json('/api/cloud/auth', postJson('/api/cloud/auth', {
      action: 'login', email: victim, password: 'wrong-pass-2026', ...cap,
    }));
    assert.equal(r.status, 401, `第 ${i + 1} 次错误密码应返回 401`);
  }
  const cap = await captcha('cloud:login');
  const blocked = await json('/api/cloud/auth', postJson('/api/cloud/auth', {
    action: 'login', email: victim, password: 'test-pass-2026', ...cap,
  }));
  assert.equal(blocked.status, 429, '达到阈值后应进入锁定期');
  assert.ok(blocked.body.error?.includes('秒'), '应提示剩余等待时间');
  return blocked.body.error;
});

await check('认证审计日志与失败记录落库', async () => {
  return withDb(async conn => {
    const [all] = await conn.execute(
      "SELECT action, ok, reason FROM zw_auth_audit WHERE action LIKE 'cloud_%' OR action LIKE 'local_%'",
    );
    assert.ok(all.length >= 5, '应记录注册/登录/退出等认证事件');
    assert.ok(all.some(r => r.ok === 0), '应记录失败事件');
    const [guards] = await conn.execute('SELECT subject, failures FROM zw_auth_guard');
    assert.ok(guards.some(g => Number(g.failures) >= 5), '应记录失败计数与锁定');
    // 清理本轮防护数据，保证连续两次 E2E 不互相影响
    await conn.execute("DELETE FROM zw_auth_guard WHERE subject LIKE 'acct:e2e_%' OR subject LIKE 'ip:%'");
    await conn.execute("DELETE FROM zw_email_codes WHERE email_lc LIKE 'e2e_%'");
    await conn.execute("DELETE FROM zw_captcha WHERE scene LIKE 'cloud:%' OR scene LIKE 'local:%' OR scene LIKE 'code:%'");
    return `${all.length} 条认证审计 · ${guards.length} 条防护记录`;
  });
});

await check('清理 E2E 本机测试账号', async () => {
  await cleanupLocalAccounts();
});

await check('还原运行前 Vault 快照', async () => {
  const w = await json('/api/vault', postJson('/api/vault', { vault: originalVault }));
  assert.equal(w.status, 200);
});

const summary = { base: BASE, total: checks.length, passed: checks.length - failed, failed };
console.log(`\n结果：${summary.passed}/${summary.total} 通过\n`);
if (failed) {
  console.log('失败项：', JSON.stringify(checks.filter(c => !c.ok), null, 2));
  process.exit(1);
}
