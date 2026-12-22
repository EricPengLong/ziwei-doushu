/**
 * 发信通道诊断：创建一个临时收件邮箱，然后用候选通道发一封测试邮件，
 * 轮询收件箱确认是否真实送达。用于验证 SMTP / HTTP 发信 provider 是否可用。
 *
 *   node scripts/mail-probe.mjs guerrilla   # 零注册临时发信域
 *   node scripts/mail-probe.mjs smtp        # 使用 .env.local 中的 SMTP_* 配置
 */
import crypto from 'node:crypto';
import dns from 'node:dns';

// Windows 上系统 DNS 走 IPv6 链路本地地址时 MX 查询会 ECONNREFUSED，
// 指定公共 DNS 保证直投模式能查到收件方 MX（容器内由 Docker DNS 接管，不受影响）。
try { dns.setServers(['223.5.5.5', '119.29.29.29']); } catch { /* 忽略 */ }

const mode = process.argv[2] || 'guerrilla';
const API = 'https://api.mail.tm';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeInbox() {
  const domains = await (await fetch(`${API}/domains`)).json();
  const domain = domains['hydra:member']?.[0]?.domain;
  if (!domain) throw new Error('mail.tm 未返回可用域名');
  const address = `zw${Date.now().toString(36)}${crypto.randomInt(1000, 9999)}@${domain}`;
  const password = `Zw#${crypto.randomUUID().slice(0, 12)}`;
  const created = await fetch(`${API}/accounts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  });
  if (!created.ok) throw new Error(`创建收件箱失败 ${created.status}: ${(await created.text()).slice(0, 200)}`);
  const token = await (await fetch(`${API}/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, password }),
  })).json();
  if (!token.token) throw new Error(`获取 token 失败: ${JSON.stringify(token).slice(0, 200)}`);
  return { address, token: token.token };
}

async function sendGuerrilla(to, code) {
  const g = await (await fetch('https://api.guerrillamail.com/ajax.php?f=get_email_address')).json();
  if (!g.sid_token) throw new Error(`Guerrilla 会话失败: ${JSON.stringify(g).slice(0, 200)}`);
  const body = new URLSearchParams({
    sid_token: g.sid_token,
    email: to,
    subject: `【紫微命盘】验证码 ${code}`,
    body: `你正在进行身份验证。\n验证码：${code}\n10 分钟内有效。`,
  });
  const res = await fetch('https://api.guerrillamail.com/ajax.php?f=send_email', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await res.text();
  return { from: g.email_addr, status: res.status, response: text.slice(0, 400) };
}

async function sendSmtp(to, code) {
  const nodemailer = (await import('nodemailer')).default;
  const cfg = {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === '1' || Number(process.env.SMTP_PORT) === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  };
  if (!cfg.host) throw new Error('未配置 SMTP_HOST');
  const t = nodemailer.createTransport(cfg);
  const info = await t.sendMail({
    from: process.env.SMTP_FROM || cfg.auth.user, to,
    subject: `【紫微命盘】验证码 ${code}`, text: `验证码：${code}`,
  });
  t.close();
  return { from: cfg.auth.user, status: 200, response: JSON.stringify(info).slice(0, 300) };
}

async function sendDirect(to, code) {
  const nodemailer = (await import('nodemailer')).default;
  const { resolveMx } = await import('node:dns/promises');
  const domain = to.split('@')[1];
  const mx = await resolveMx(domain);
  if (!mx.length) throw new Error(`${domain} 无 MX 记录`);
  const host = mx.sort((a, b) => a.priority - b.priority)[0].exchange;
  // 自己查 MX、自己建 SMTP 会话，不需要任何第三方中继账号
  const t = nodemailer.createTransport({
    host, port: 25, secure: false, requireTLS: false,
    connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 25_000,
    tls: { rejectUnauthorized: false },
  });
  const from = process.env.SMTP_FROM || 'no-reply@pltoo.cn';
  const info = await t.sendMail({
    from, to,
    subject: `【紫微命盘】验证码 ${code}`,
    text: `你正在进行身份验证。\n验证码：${code}\n10 分钟内有效。`,
  });
  t.close();
  return { from, mx: host, status: 200, response: JSON.stringify(info).slice(0, 300) };
}

async function waitForMail(token, code, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    let list = {};
    try {
      const res = await fetch(`${API}/messages`, { headers: { Authorization: `Bearer ${token}` } });
      list = await res.json();
    } catch { await sleep(3000); continue; }
    const msgs = list['hydra:member'] || [];
    const hit = msgs.find((m) => (m.subject || '').includes(code) || (m.intro || '').includes(code));
    if (hit) {
      const full = await (await fetch(`${API}/messages/${hit.id}`, { headers: { Authorization: `Bearer ${token}` } })).json();
      return { subject: full.subject, from: full.from?.address, text: (full.text || '').slice(0, 300) };
    }
    await sleep(3000);
  }
  return null;
}

const inbox = await makeInbox();
const code = String(crypto.randomInt(100000, 999999));
console.log(`收件箱：${inbox.address}`);
console.log(`测试验证码：${code}`);
const send = mode === 'smtp' ? sendSmtp : mode === 'direct' ? sendDirect : sendGuerrilla;
try {
  const r = await send(inbox.address, code);
  console.log(`发信结果：${JSON.stringify(r)}`);
} catch (e) {
  console.log(`发信异常：${e.message}`);
  process.exit(1);
}
const mail = await waitForMail(inbox.token, code);
console.log(mail ? `✅ 真实送达：${JSON.stringify(mail)}` : '❌ 45 秒内未收到邮件');
process.exit(mail ? 0 : 2);
