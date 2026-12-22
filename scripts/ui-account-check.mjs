/**
 * 真实浏览器 UI 自检：验证「登录后顶部显示昵称 + 退出登录」、
 * 「我的命盘」弹框的会员中心 / 账户标签不再提示未登录，
 * 云账号的影子身份不会被误报成「同时已登录本机账号」，
 * 以及只登录本机账号时 /mine 也识别为已登录。
 *
 *   npm run ui:check
 *   E2E_BASE_URL=http://www.pltoo.cn:8001 npm run ui:check
 *
 * 与 e2e.mjs（只打 API）互补：这里用本机 Chrome 无头模式 + CDP 注入真实会话
 * cookie，等 React 挂载完成后直接读渲染出来的 DOM，断言顶部账号区文案。
 * 用完自动删除临时测试账号，不留数据。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.E2E_BASE_URL || 'http://127.0.0.1:8001').replace(/\/$/, '');
const PORT = 9300 + Math.floor(Math.random() * 200);
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const CHROME = CHROME_CANDIDATES.find(p => existsSync(p));

const env = Object.fromEntries(
  (() => { try { return readFileSync('.env.local', 'utf8'); } catch { return ''; } })()
    .split(/\r?\n/).filter(l => /^[A-Z0-9_]+=/.test(l))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim()]; }),
);
const PEEK = { 'x-admin-token': env.ADMIN_TOKEN, 'x-zw-peek-token': env.E2E_PEEK_TOKEN };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function post(path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { r, j, setCookie: r.headers.getSetCookie?.() || [r.headers.get('set-cookie')].filter(Boolean) };
}

async function captcha(scene) {
  const r = await fetch(`${BASE}/api/auth/captcha?scene=${encodeURIComponent(scene)}`, { headers: PEEK });
  const j = await r.json();
  assert.equal(r.status, 200, `图形验证码签发失败：${JSON.stringify(j)}`);
  assert.ok(j.devAnswer, '自检需要 .env.local 里的 E2E_PEEK_TOKEN');
  return { captchaId: j.id, captchaAnswer: j.devAnswer };
}

/** 极简 CDP 客户端：Node 22 自带 WebSocket */
class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data));
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      } else this.listeners.forEach(fn => fn(m));
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  waitFor(method, sessionId, timeout = 20_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(`等待 ${method} 超时`)); }, timeout);
      const fn = m => { if (m.method === method && m.sessionId === sessionId) { cleanup(); resolve(m); } };
      const cleanup = () => { clearTimeout(timer); this.listeners = this.listeners.filter(x => x !== fn); };
      this.listeners.push(fn);
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const READ_LABELS = `[...document.querySelectorAll('button')]
  .map(b => (b.textContent || '').trim())
  .filter(t => /注册|登录|退出|▾/.test(t)).join(' | ')`;

async function main() {
  assert.ok(CHROME, '未找到 Chrome / Edge，无法做真实浏览器自检');
  const NICK = 'UI自检用户';
  const email = `uicheck_${Date.now()}@example.test`;
  const password = 'ui-check-2026';
  const localName = `uiclocal${Date.now().toString().slice(-8)}`;
  let chrome, cdp, profile, conn;

  try {
    // 1) 用自检通道注册一个临时云账号，拿到真实会话 cookie
    const capCode = await captcha('code:register');
    const send = await post('/api/auth/email-code',
      { email, purpose: 'register', ...capCode }, PEEK);
    assert.equal(send.r.status, 200, `发送邮箱验证码失败：${JSON.stringify(send.j)}`);
    assert.match(send.j.devCode || '', /^\d{6}$/, '自检应回显 6 位验证码');
    const cap2 = await captcha('cloud:register');
    const reg = await post('/api/cloud/auth', {
      action: 'register', email, password, name: NICK,
      emailCode: send.j.devCode, ...cap2,
    });
    assert.equal(reg.r.status, 200, `注册失败：${JSON.stringify(reg.j)}`);
    const session = reg.setCookie.map(c => c.split(';')[0].trim())
      .find(kv => /session|token|sid/i.test(kv.split('=')[0]));
    assert.ok(session, `注册未返回会话 cookie：${JSON.stringify(reg.setCookie)}`);
    const [cookieName, cookieValue] = [session.slice(0, session.indexOf('=')), session.slice(session.indexOf('=') + 1)];
    console.log(`  临时账号 ${email} 已注册，昵称「${NICK}」`);

    // 2) 启动无头浏览器并注入会话
    profile = mkdtempSync(join(tmpdir(), 'zw-ui-'));
    chrome = spawn(CHROME, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true });

    let version;
    for (let i = 0; i < 60; i++) {
      try { version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; }
      catch { await sleep(250); }
    }
    assert.ok(version?.webSocketDebuggerUrl, 'Chrome 调试端口未就绪');
    cdp = await CDP.connect(version.webSocketDebuggerUrl);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Network.setCookie', { name: cookieName, value: cookieValue, url: BASE + '/' }, sessionId);
    const loaded = cdp.waitFor('Page.loadEventFired', sessionId);
    await cdp.send('Page.navigate', { url: `${BASE}/chart` }, sessionId);
    await loaded;
    await sleep(2500); // 等 VaultProvider 拉取云账号并让 React 完成渲染

    const evaluate = async expression => {
      const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      return r.result.value;
    };

    const loggedIn = await evaluate(READ_LABELS);
    console.log(`  登录后顶部账号区：${loggedIn}`);
    assert.ok(loggedIn.includes(NICK), '登录后未显示用户昵称');
    assert.ok(loggedIn.includes('退出登录'), '登录后未显示退出登录');
    assert.ok(!loggedIn.includes('注册 / 登录（邮箱）'), '登录后仍显示注册入口');

    // 云账号经 /api/auth 会返回一个「影子本机身份」供会员中心使用；
    // 顶部菜单必须识别 accountType，不能误报成「同时已登录本机账号」。
    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').includes('▾'))?.click(); true`);
    await sleep(400);
    const dropdownText = await evaluate('document.body.innerText');
    assert.ok(!dropdownText.includes('同时已登录本机账号'),
      '云账号的影子身份被误报成另一套本机账号登录');
    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').includes('▾'))?.click(); true`);
    await sleep(300);

    // /mine 页同一套导航也应一致
    const loadedMine = cdp.waitFor('Page.loadEventFired', sessionId);
    await cdp.send('Page.navigate', { url: `${BASE}/mine` }, sessionId);
    await loadedMine;
    await sleep(2000);
    const mineLabels = await evaluate(READ_LABELS);
    console.log(`  /mine 顶部账号区：${mineLabels}`);
    assert.ok(mineLabels.includes(NICK) && mineLabels.includes('退出登录'), '/mine 未显示昵称与退出登录');
    const mineBody = await evaluate('document.body.innerText');
    assert.ok(mineBody.includes('☁ 云端已连接'), '/mine 云同步状态卡未显示已连接');
    assert.ok(!mineBody.includes('登录后即可在手机'), '/mine 仍对已登录用户提示「登录后即可」');

    // 2.5) 打开「我的命盘」弹框：会员中心与账户页都必须认云账号的登录态
    const loadedChart = cdp.waitFor('Page.loadEventFired', sessionId);
    await cdp.send('Page.navigate', { url: `${BASE}/chart` }, sessionId);
    await loadedChart;
    await sleep(2200);
    const MODAL_TEXT = `(() => { const m = [...document.querySelectorAll('div')]
      .find(d => getComputedStyle(d).position === 'fixed' && getComputedStyle(d).zIndex === '110');
      return m ? m.innerText : ''; })()`;
    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').includes('会员中心'))?.click(); true`);
    await sleep(900);
    const memberText = await evaluate(MODAL_TEXT);
    console.log(`  会员中心弹框文案片段：${memberText.slice(0, 90).replace(/\s+/g, ' ')}`);
    assert.ok(memberText.length > 0, '会员中心弹框未打开');
    assert.ok(!memberText.includes('登录后即可查看套餐与订单'), '会员中心仍提示要登录');
    assert.ok(/套餐|体验权益/.test(memberText), '会员中心未渲染套餐内容');

    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').trim() === '账户')?.click(); true`);
    await sleep(600);
    const accountText = await evaluate(MODAL_TEXT);
    console.log(`  账户标签文案片段：${accountText.slice(0, 90).replace(/\s+/g, ' ')}`);
    assert.ok(accountText.includes(NICK), '账户页未显示云账号昵称');
    assert.ok(accountText.includes('云同步账号'), '账户页未标明云同步账号');
    assert.ok(!accountText.includes('用户名（2–20'), '账户页仍显示未登录表单');
    assert.ok(!accountText.includes('登录后即可查看套餐'), '账户页仍是未登录状态');

    // 关掉弹框再验证退出（否则弹框里的按钮会干扰选择器）
    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').trim() === '×')?.click(); true`);
    await sleep(400);

    // 3) 点击「退出登录」，应回到注册入口
    await evaluate(`[...document.querySelectorAll('button')]
      .find(b => (b.textContent || '').trim() === '退出登录')?.click(); true`);
    await sleep(1200);
    const loggedOut = await evaluate(READ_LABELS);
    console.log(`  退出后顶部账号区：${loggedOut}`);
    assert.ok(loggedOut.includes('注册 / 登录（邮箱）'), '退出后未回到注册入口');
    assert.ok(!loggedOut.includes('退出登录'), '退出后仍显示退出登录');

    // 4) 只登录本机账号时，/mine 的云同步状态卡也必须识别为已登录
    const capLocal = await captcha('local:register');
    const regLocal = await post('/api/auth', {
      action: 'register', username: localName, password: 'LocalCheck2026', ...capLocal,
    });
    assert.equal(regLocal.r.status, 200, `本机账号注册失败：${JSON.stringify(regLocal.j)}`);
    const localCookie = regLocal.setCookie.map(c => c.split(';')[0].trim())
      .find(kv => kv.startsWith('zw_session='));
    assert.ok(localCookie, '本机账号注册未返回 zw_session');
    await cdp.send('Network.setCookie', {
      name: 'zw_session', value: localCookie.slice('zw_session='.length), url: BASE + '/',
    }, sessionId);
    const loadedLocal = cdp.waitFor('Page.loadEventFired', sessionId);
    await cdp.send('Page.navigate', { url: `${BASE}/mine` }, sessionId);
    await loadedLocal;
    await sleep(1800);
    const localBody = await evaluate('document.body.innerText');
    const localLabels = await evaluate(READ_LABELS);
    console.log(`  本机账号 /mine 顶部账号区：${localLabels}`);
    assert.ok(localBody.includes('◉ 已登录本机账号'), '本机账号登录后 /mine 仍显示未登录');
    assert.ok(!localBody.includes('登录后即可在手机'), '本机账号登录仍提示「登录后即可」');
    assert.ok(localLabels.includes(localName), '本机账号登录后顶部未显示用户名');
    assert.ok(localLabels.includes('退出登录'), '本机账号登录后未显示退出登录');

    console.log('\n  UI 自检通过：云账号昵称 / 退出登录 / 无双账号误报 / 两个页面 / 云同步状态 / 会员中心 / 账户标签 / 退出后回到注册入口 / 本机账号登录态');
  } finally {
    cdp?.close();
    if (chrome && !chrome.killed) { try { chrome.kill(); } catch { /* ignore */ } }
    if (profile) { try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ } }
    // 清理临时账号：云表有 ON DELETE CASCADE，一行即可带走会话 / 云端档案
    try {
      const mysql = (await import('mysql2/promise')).default;
      conn = await mysql.createConnection({
        host: env.MYSQL_HOST || '127.0.0.1', port: Number(env.MYSQL_PORT || 3306),
        user: env.MYSQL_USER || 'root', password: env.MYSQL_PASSWORD || '', database: 'zhiwei',
      });
      // 云账号登录后服务端会懒绑定一个影子本机账号，这里连同它一起删干净
      const [users] = await conn.execute(
        'SELECT id FROM zw_cloud_users WHERE email_lc = ?', [email.toLowerCase()],
      );
      if (users.length) {
        const cloudId = users[0].id;
        const [bindings] = await conn.execute(
          'SELECT local_uid FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloudId],
        );
        if (bindings.length) {
          const uid = bindings[0].local_uid;
          await conn.execute('DELETE FROM zw_orders WHERE uid = ?', [uid]);
          await conn.execute('DELETE FROM zw_history WHERE owner = ?', [`u:${uid}`]);
          await conn.execute('DELETE FROM zw_user_sessions WHERE user_id = ?', [uid]);
          await conn.execute('DELETE FROM zw_users WHERE id = ?', [uid]);
          await conn.execute('DELETE FROM zw_cloud_bindings WHERE cloud_user_id = ?', [cloudId]);
        }
        await conn.execute('DELETE FROM zw_cloud_users WHERE id = ?', [cloudId]);
      }
      await conn.execute('DELETE FROM zw_email_codes WHERE email_lc = ?', [email.toLowerCase()]);
      await conn.execute('DELETE FROM zw_auth_audit WHERE subject = ?', [email.toLowerCase()]);
      await conn.execute('DELETE FROM zw_users WHERE username_lc = ?', [localName.toLowerCase()]);
      await conn.execute('DELETE FROM zw_auth_audit WHERE subject = ?', [localName.toLowerCase()]);
      await conn.end();
      console.log('  临时云账号 / 影子绑定 / 本机账号均已清理');
    } catch (e) { console.log(`  (清理跳过：${e?.message || e})`); }
  }
}

main().catch(e => { console.error('\n  UI 自检失败：', e.message); process.exit(1); });
