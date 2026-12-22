/**
 * SMTP 中继自检：在重建容器之前，先确认「邮箱地址 + 授权码」能不能真的登录并发出邮件。
 *
 *   npm run mail:check
 *
 * 只读取本地 .env.local（不进版本库、不打印任何密钥），不会改动站点配置。
 * 配了 SMTP_HOST 时：先 verify() 校验鉴权，再自发自收一封测试邮件到 SMTP_USER 自己。
 * 没配时：提示当前为零账号直投模式，以及切到标准中继需要填什么。
 */
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

const file = path.resolve(process.cwd(), '.env.local');
const env = {};
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    env[m[1]] = v;
  }
}
for (const [k, v] of Object.entries(process.env)) {
  if (/^(SMTP_|MAIL_)/.test(k) && v) env[k] = v;
}

const host = (env.SMTP_HOST || '').trim();
const user = (env.SMTP_USER || '').trim();
const pass = env.SMTP_PASS || '';
const port = Number(env.SMTP_PORT || (host.includes('smtp.') ? 465 : 587)) || 587;
const from = (env.SMTP_FROM || user || '').trim();

function hint(err) {
  const s = String(err && err.message ? err.message : err);
  if (/535|534|530|auth|BadCredentials|Invalid login/i.test(s)) {
    return '鉴权失败：SMTP_PASS 必须是「授权码 / 应用专用密码」，不是邮箱登录密码；并确认邮箱设置里已开启 IMAP/SMTP 服务。';
  }
  if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EHOST/i.test(s)) {
    return `连不上 ${host}:${port}：检查出站 465/587 是否被防火墙或运营商拦截；也可试 SMTP_PORT=587。`;
  }
  if (/553|501|sender|from/i.test(s)) {
    return '发件人被拒：中继要求发件人等于登录账号，请设置 SMTP_FROM 与 SMTP_USER 完全一致。';
  }
  return s;
}

if (!host) {
  console.log('当前：零账号自托管直投（direct）——未配置 SMTP_HOST，站点已能真实发送验证码。');
  console.log('');
  console.log('若想让 QQ / 163 的验证码稳定进收件箱，在 .env.local 里填入 3 个值后重跑本命令：');
  console.log('  SMTP_HOST=smtp.qq.com        （163 用 smtp.163.com，Gmail 用 smtp.gmail.com + SMTP_PORT=587）');
  console.log('  SMTP_USER=你的邮箱地址');
  console.log('  SMTP_PASS=邮箱设置里生成的 SMTP 授权码');
  console.log('验证通过后执行 docker compose up -d --build 重建即自动切换到中继。');
  process.exit(0);
}

if (!user || !pass) {
  console.error('SMTP_HOST 已配置，但 SMTP_USER / SMTP_PASS 缺失，请在 .env.local 补齐后重试。');
  process.exit(1);
}

console.log(`SMTP 自检：${host}:${port}  账号 ${user}  发件人 ${from || user}${port === 465 ? '  (SSL)' : '  (STARTTLS)'}`);
const transport = nodemailer.createTransport({
  host, port,
  secure: env.SMTP_SECURE === '1' || port === 465,
  requireTLS: !(env.SMTP_SECURE === '1' || port === 465),
  auth: { user, pass },
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
});

try {
  await transport.verify();
  console.log('  1/2 登录鉴权通过');
  const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
  await transport.sendMail({
    from: `"紫微命盘 SMTP 自检" <${from || user}>`,
    to: user,
    subject: `【紫微命盘】SMTP 自检 ${code}`,
    text: `这是一封自检邮件，验证码 ${code}。收到即说明中继可用，可放心填写到 .env.local 并重建容器。`,
  });
  console.log(`  2/2 测试邮件已发往 ${user}（自发自收），请到收件箱/垃圾箱确认`);
  console.log('');
  console.log('自检通过。执行 docker compose up -d --build 重建后，站点会自动切换到标准中继；');
  console.log('再用 npm run mail:e2e 与 curl http://www.pltoo.cn:8001/api/auth/security 复核。');
} catch (e) {
  console.error('\n自检失败：' + hint(e));
  console.error('原始错误：' + String(e && e.message ? e.message : e).slice(0, 200));
  process.exitCode = 1;
} finally {
  transport.close();
}
