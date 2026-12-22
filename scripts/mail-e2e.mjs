/**
 * 真实邮件端到端回归（适用于 direct 直投与 SMTP 中继两种通道）
 *
 *   node scripts/mail-e2e.mjs                          # 默认 http://127.0.0.1:8001
 *   E2E_BASE_URL=http://www.pltoo.cn:8001 node scripts/mail-e2e.mjs
 *
 * 流程：创建一个真实可收信的临时邮箱 → 通过站点接口签发图形验证码 →
 * 请求邮箱验证码 → 服务器按当前通道真实投递 → 轮询收件箱读到 6 位验证码 →
 * 用它完成注册 → 再走一次找回密码 → 用新密码登录 → 注销测试账号。
 * 真实邮箱在生产发信模式下不允许回显 devCode（防自检令牌变成改密后门），
 * 因此这里全程使用邮件里真正收到的验证码，并断言接口没有回显明文。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASE = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8001').replace(/\/$/, '');
const MAIL_API = 'https://api.mail.tm';
const ADMIN_TOKEN = (() => {
  let raw = '';
  try { raw = readFileSync('.env.local', 'utf8'); } catch { /* 允许环境变量传入 */ }
  return process.env.E2E_ADMIN_TOKEN || /^ADMIN_TOKEN=(.*)$/m.exec(raw)?.[1]?.trim() || '';
})();
const PEEK_TOKEN = (() => {
  let raw = '';
  try { raw = readFileSync('.env.local', 'utf8'); } catch { /* 允许环境变量传入 */ }
  return process.env.E2E_PEEK_TOKEN || /^E2E_PEEK_TOKEN=(.*)$/m.exec(raw)?.[1]?.trim() || '';
})();
assert.ok(ADMIN_TOKEN && PEEK_TOKEN, '需要 .env.local 里的 ADMIN_TOKEN 与 E2E_PEEK_TOKEN');
const PEEK = { 'x-admin-token': ADMIN_TOKEN, 'x-zw-peek-token': PEEK_TOKEN };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cookie = '';

async function req(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(BASE + path, { ...opts, headers, redirect: 'manual' });
  const raw = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
  if (raw.length) {
    const jar = new Map(cookie.split('; ').filter(Boolean).map((x) => {
      const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)];
    }));
    for (const c of raw) {
      const kv = c.split(';')[0].trim();
      const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  let body = null;
  try { body = await r.json(); } catch { /* 非 JSON 响应 */ }
  return { status: r.status, body };
}
const post = (body, extra = {}) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...PEEK, ...extra },
  body: JSON.stringify(body),
});

async function captcha(scene) {
  const r = await req(`/api/auth/captcha?scene=${encodeURIComponent(scene)}`, { headers: PEEK });
  assert.equal(r.status, 200, `图形验证码签发失败：${JSON.stringify(r.body)}`);
  assert.ok(r.body.devAnswer, '自检令牌无效');
  return { captchaId: r.body.id, captchaAnswer: r.body.devAnswer };
}

async function makeInbox() {
  const domains = await (await fetch(`${MAIL_API}/domains`)).json();
  const domain = domains['hydra:member']?.[0]?.domain;
  assert.ok(domain, 'mail.tm 未返回可用域名');
  const address = `mail${Date.now().toString(36)}${crypto.randomInt(100, 999)}@${domain}`;
  const password = `Zw#${crypto.randomUUID().slice(0, 12)}`;
  const created = await fetch(`${MAIL_API}/accounts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  assert.equal(created.status, 201, `创建临时邮箱失败 ${created.status}: ${(await created.text()).slice(0, 160)}`);
  const t = await (await fetch(`${MAIL_API}/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  })).json();
  assert.ok(t.token, `获取收件令牌失败：${JSON.stringify(t).slice(0, 160)}`);
  return { address, token: t.token };
}

async function readCode(inbox, label, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`${MAIL_API}/messages`, {
        headers: { Authorization: `Bearer ${inbox.token}` },
      })).json();
      for (const m of list['hydra:member'] || []) {
        if (!(m.subject || '').includes('紫微命盘') || !(m.subject || '').includes(label)) continue;
        const full = await (await fetch(`${MAIL_API}/messages/${m.id}`, {
          headers: { Authorization: `Bearer ${inbox.token}` },
        })).json();
        const code = (full.text || full.intro || '').match(/验证码[：:]\s*(\d{6})/)?.[1]
          || (full.subject || '').match(/(\d{6})/)?.[1];
        if (code) return { code, from: full.from?.address, subject: full.subject };
      }
    } catch { /* 临时邮箱偶发限流，下一轮重试 */ }
    await sleep(2500);
  }
  throw new Error(`${label} 验证码邮件 60 秒内未送达`);
}

let inbox;
let passed = 0;
function ok(name, detail = '') { passed++; console.log(`  PASS  ${name}${detail ? ` · ${detail}` : ''}`); }

try {
  const sec = await req('/api/auth/security');
  assert.equal(sec.status, 200);
  // direct（服务器直投）与 smtp（标准中继）都会真实发信，只有 off/演示模式不允许；
  // 因此这里只校验「处于真实发信通道」，具体通道由 .env.local 决定。
  assert.ok(['direct', 'smtp'].includes(sec.body.mailTransport),
    `发信通道应为真实发信模式，实际 ${sec.body.mailTransport}`);
  assert.equal(sec.body.emailCodeRequired, true, '邮箱验证码应为必填');
  ok('安全状态：真实发信通道已启用、注册强制邮箱验证码',
    `transport=${sec.body.mailTransport} · mode=${sec.body.emailCodeMode}`);

  inbox = await makeInbox();
  ok('创建真实收件邮箱', inbox.address);

  // ── 注册：真实收码 → 注册成功 ─────────────────────────────
  const cap1 = await captcha('code:register');
  const sent = await req('/api/auth/email-code', post({
    email: inbox.address, purpose: 'register', ...cap1,
  }));
  assert.equal(sent.status, 200, `发码失败：${JSON.stringify(sent.body)}`);
  assert.equal(sent.body.mode, 'smtp', `应真实发信，实际 ${JSON.stringify(sent.body)}`);
  assert.ok(!sent.body.deliveryError, `投递失败：${sent.body.deliveryError}`);
  assert.ok(!sent.body.devCode, '真实邮箱不应回显验证码明文（防止自检令牌被滥用改密）');
  ok('站点接口签发并投递注册验证码', 'mode=smtp · 明文未回显');

  const mail1 = await readCode(inbox, '注册新账号');
  assert.ok(/^\d{6}$/.test(mail1.code || ''), '邮件里应含 6 位验证码');
  ok('真实收到验证码邮件并校验一致', `from=${mail1.from} · ${mail1.code}`);

  const password = 'ZwMail2026x';
  const cap2 = await captcha('cloud:register');
  const reg = await req('/api/cloud/auth', post({
    action: 'register', email: inbox.address, password, emailCode: mail1.code, ...cap2,
  }));
  assert.equal(reg.status, 200, `注册失败：${JSON.stringify(reg.body)}`);
  ok('用邮件里的验证码完成注册', reg.body.user?.email || '');

  // ── 找回密码：再收一封 → 重置 → 新密码登录 ───────────────
  const cap3 = await captcha('code:reset');
  const sent2 = await req('/api/auth/email-code', post({
    email: inbox.address, purpose: 'reset', ...cap3,
  }));
  assert.equal(sent2.status, 200, `重置发码失败：${JSON.stringify(sent2.body)}`);
  assert.equal(sent2.body.mode, 'smtp', `重置验证码应真实发信：${JSON.stringify(sent2.body)}`);
  const mail2 = await readCode(inbox, '重置密码');
  assert.ok(!sent2.body.devCode, '找回密码的真实邮箱同样不应回显验证码明文');
  assert.ok(/^\d{6}$/.test(mail2.code || ''), '重置密码邮件里应含 6 位验证码');
  ok('真实收到找回密码验证码', mail2.code);

  const newPassword = 'ZwMail2026y';
  const cap4 = await captcha('cloud:reset');
  const reset = await req('/api/cloud/auth', post({
    action: 'reset', email: inbox.address, password: newPassword,
    emailCode: mail2.code, ...cap4,
  }));
  assert.equal(reset.status, 200, `重置失败：${JSON.stringify(reset.body)}`);
  ok('找回密码成功', reset.body.note || '');

  const cap5 = await captcha('cloud:login');
  const login = await req('/api/cloud/auth', post({
    action: 'login', email: inbox.address, password: newPassword, ...cap5,
  }));
  assert.equal(login.status, 200, `新密码登录失败：${JSON.stringify(login.body)}`);
  ok('用新密码登录成功');

  const del = await req('/api/cloud/auth', { method: 'DELETE', headers: PEEK });
  assert.equal(del.status, 200, `清理测试账号失败：${JSON.stringify(del.body)}`);
  ok('注销测试云账号，无残留数据');

  console.log(`\n结果：${passed}/${passed} 通过 · 邮箱验证码全流程真实收发\n`);
} catch (e) {
  console.error(`\n  FAIL  ${e.message}\n`);
  if (cookie) {
    try { await req('/api/cloud/auth', { method: 'DELETE', headers: PEEK }); console.log('  已尝试清理测试账号'); }
    catch { /* 忽略清理失败 */ }
  }
  process.exit(1);
}
