/**
 * MySQL 存储层冒烟测试：直接验证建表、账户、数据库会话、历史、订单、
 * 本机 Vault、分享、云端资产事务/幂等合并，排盘快照、设置、断语缓存、
 * 每日配额与限流窗口，以及图形验证码/邮箱 OTP/失败锁定/审计的 SQL，
 * 跑完自行清理测试数据。
 *
 *   MYSQL_HOST=127.0.0.1 MYSQL_PASSWORD=xxx npx tsx scripts/db-smoke.mts
 *   或：npm run db:smoke（读取 .env.local 需自行 export）
 */
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 未显式 export 时，从 .env.local 读取 MYSQL_* 配置
const envFile = path.join(process.cwd(), '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(MYSQL_[A-Z_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
}

import { exec, query } from '../lib/server/mysql';
import { checkQuota, usageToday, recentDays, todayTotals, dayKey } from '../lib/server/stats';
import * as store from '../lib/server/store';
import { putVault, getVault } from '../lib/server/vault';
import { createShare, getShare, listShares, deleteShare } from '../lib/server/shares';
import { writeCloudVault, readCloudVault, clearCloudVault } from '../lib/server/cloud-vault';
import { mergeVault, type Vault } from '../lib/vault/types';
import {
  newCaptcha, checkCaptcha, requestEmailCode, consumeEmailCode, passwordPolicy,
  guardSubjects, guardFailure, guardState, guardSuccess, auditAuth,
} from '../lib/server/auth-security';

const tag = `smoke_${Date.now()}`;
const owner = `v:${tag}`;
const uid = crypto.randomUUID();
const cloudUid = crypto.randomUUID();

const chart = (key: string): Vault => ({
  charts: {
    [key]: {
      key, name: key, label: key,
      birth: { year: 1990, month: 3, day: 8, hour: 2, gender: 'female' },
      messages: [], fortunes: [], lastOpenedAt: '', updatedAt: new Date().toISOString(),
    },
  },
  events: [{ id: `evt-${key}`, kind: 'checkin', title: key, at: new Date().toISOString() }],
  points: 1, streak: 1, updatedAt: new Date().toISOString(),
});

async function main() {
  const r = await store.registerUser(tag, 'pass-2026');
  assert.equal(r.ok, true, `注册失败 ${r.error}`);
  const realUid = r.user!.id;
  assert.ok((await store.findUser(realUid))?.username === tag);
  assert.ok((await store.verifyUser(tag, 'pass-2026')) !== null);
  assert.equal((await store.verifyUser(tag, 'bad')) === null, true);
  console.log('OK  zw_users 注册/查询/口令校验');

  assert.equal((await store.setMember(realUid, true))?.memberActive, true);
  assert.equal((await store.setMember(realUid, false))?.memberActive, false);
  console.log('OK  zw_users 会员开关');

  const h = await store.addHistory(owner, {
    name: '冒烟', label: '1990-03-08', key: 'smoke-key',
    birth: { year: 1990, month: 3, day: 8, hour: 2, gender: 'female' },
  });
  assert.equal((await store.listHistory(owner)).length >= 1, true);
  assert.equal((await store.patchHistory(owner, h.id, { note: 'hi', tags: ['a'], favorite: true }))?.favorite, true);
  assert.equal((await store.mergeVisitorHistory(tag, realUid)), 1);
  assert.equal(await store.removeHistory(`u:${realUid}`, h.id), true);
  console.log('OK  zw_history 增改查删/访客合并');

  const o = await store.createOrder(realUid, 'month');
  assert.equal(o.ok, true);
  assert.equal((await store.listOrders(realUid)).length >= 1, true);
  const paid = await store.payOrder(realUid, o.order!.id);
  assert.equal(paid.ok, true);
  assert.equal((await store.findUser(realUid))?.member, true);
  const o2 = await store.createOrder(realUid, 'year');
  assert.equal(await store.cancelOrder(realUid, o2.order!.id), true);
  console.log('OK  zw_orders 下单/支付/取消');

  await putVault(owner, chart('smoke-vault'));
  assert.equal(Object.keys((await getVault(owner)).charts).length, 1);
  console.log('OK  zw_local_vault 读写');

  const s = await createShare({
    owner, title: '冒烟分享', chartKey: 'smoke-key', kind: 'chart', snapshot: { a: 1 },
  });
  assert.equal((await getShare(s.token))?.title, '冒烟分享');
  assert.equal((await listShares(owner)).length >= 1, true);
  assert.equal(await deleteShare(s.token, owner), true);
  console.log('OK  zw_shares 创建/读取/列表/删除');

  await exec(
    `INSERT INTO zw_cloud_users (id,email,email_lc,name,salt,password_hash,created_at)
     VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(3))`,
    [cloudUid, `${tag}@example.test`, `${tag}@example.test`, 'smoke', 'x', 'y',],
  );
  const a = chart('cloud-a');
  await writeCloudVault(cloudUid, a);
  const remote = await readCloudVault(cloudUid);
  assert.ok(remote.charts['cloud-a']);
  const merged = mergeVault(remote, chart('cloud-b'));
  await writeCloudVault(cloudUid, merged);
  const both = await readCloudVault(cloudUid);
  assert.equal(Object.keys(both.charts).length, 2);
  assert.equal(both.events.length, 2);
  console.log('OK  zw_cloud_* 事务写入 / 幂等合并 / 读回');
  await clearCloudVault(cloudUid);
  assert.equal(Object.keys((await readCloudVault(cloudUid)).charts).length, 0);
  console.log('OK  云端资产清空');

  // ── 全库化 v2：登录会话 / 排盘 / 设置 / 统计 / 限流 ──
  const token = await store.signSession(realUid);
  const sessions = await query<any>('SELECT COUNT(*) AS n FROM zw_user_sessions WHERE user_id = ?', [realUid]);
  assert.equal(Number(sessions[0].n), 1, '会话未写入数据库');
  assert.equal(await store.verifySession(token), realUid);
  await store.revokeSession(token);
  assert.equal(await store.verifySession(token), null, '退出后会话仍有效');
  console.log('OK  zw_user_sessions 签发/校验/撤销');

  await exec(
    `INSERT INTO zw_chart_snapshots (owner, chart_key, birth, chart, school, created_at, updated_at)
     VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE chart = VALUES(chart), updated_at = VALUES(updated_at)`,
    [owner, 'smoke-chart', '{"year":1990}', '{"palaces":[1]}', '{"bs":"XD2"}'],
  );
  await exec(
    `INSERT INTO zw_chart_snapshots (owner, chart_key, birth, chart, school, created_at, updated_at)
     VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE chart = VALUES(chart), updated_at = VALUES(updated_at)`,
    [owner, 'smoke-chart', '{"year":1990}', '{"palaces":[1,2]}', '{"bs":"XD2"}'],
  );
  const snaps = await query<any>('SELECT chart FROM zw_chart_snapshots WHERE owner = ? AND chart_key = ?', [owner, 'smoke-chart']);
  assert.equal(JSON.parse(snaps[0].chart).palaces.length, 2, '盘面快照未幂等覆盖');
  console.log('OK  zw_chart_snapshots 幂等写入');

  await exec(
    `INSERT INTO zw_user_settings (owner, school_config, ui, updated_at)
     VALUES (?,?,?,UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE ui = VALUES(ui), updated_at = VALUES(updated_at)`,
    [owner, '{"leapMonth":"split"}', '{"seen":true}'],
  );
  const settings = await query<any>('SELECT ui FROM zw_user_settings WHERE owner = ?', [owner]);
  assert.equal(JSON.parse(settings[0].ui).seen, true);
  console.log('OK  zw_user_settings 读写');

  await exec(
    `INSERT INTO zw_reading_cache (cache_key, payload, updated_at)
     VALUES (?,?,UTC_TIMESTAMP(3))
     ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)`,
    ['smoke-reading', '{"key":"smoke-reading","topics":{}}'],
  );
  const readings = await query<any>('SELECT payload FROM zw_reading_cache WHERE cache_key = ?', ['smoke-reading']);
  assert.equal(JSON.parse(readings[0].payload).key, 'smoke-reading');
  console.log('OK  zw_reading_cache 读写');

  // 日期口径必须与 usageToday()/dayKey() 一致；用 CURDATE() 在东八区零点后会落到 UTC 前一天
  const smokeDay = dayKey();
  for (let i = 0; i < 2; i++) {
    await exec(
      `INSERT INTO zw_api_usage (\`day\`, owner, scope, total, errors, updated_at)
       VALUES (?,?,?,1,0,UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE total = total + 1`,
      [smokeDay, owner, 'auth'],
    );
  }
  const usage = await query<any>('SELECT total FROM zw_api_usage WHERE `day` = ? AND owner = ? AND scope = ?', [smokeDay, owner, 'auth']);
  assert.equal(Number(usage[0].total), 2, '每日配额未原子累加');
  assert.equal((await usageToday(owner)).auth, 2);
  assert.ok((await checkQuota(owner, 'auth', false)).ok);
  assert.ok((await recentDays(7)).length === 7);
  // 站点总量行 (__site__) 由实际接口请求写入，这里只验证读库口径可用
  assert.ok(Number.isInteger((await todayTotals()).total));
  console.log('OK  zw_api_usage 原子累加 / 统计与配额读库');

  for (let i = 0; i < 2; i++) {
    await exec(
      `INSERT INTO zw_rate_limits (bucket, hits, reset_at) VALUES (?,1,?)
       ON DUPLICATE KEY UPDATE hits = hits + 1`,
      [tag, Date.now() + 60_000],
    );
  }
  const rl = await query<any>('SELECT hits FROM zw_rate_limits WHERE bucket = ?', [tag]);
  assert.equal(Number(rl[0].hits), 2, '限流窗口未原子累加');
  console.log('OK  zw_rate_limits 原子累加');

  // ── 认证安全 v3：图形验证码 / 邮箱 OTP / 失败锁定 / 审计 ──
  const cap = await newCaptcha('cloud:login', '127.0.0.1');
  assert.ok(cap.svg.startsWith('<svg'), '应生成 SVG 验证码');
  assert.equal((await checkCaptcha({
    id: cap.id, answer: 'ZZZZ', scene: 'cloud:login', ip: '127.0.0.1',
  })).ok, false, '错误答案不应通过');
  assert.equal((await checkCaptcha({
    id: cap.id, answer: cap.answer, scene: 'local:login', ip: '127.0.0.1',
  })).ok, false, '场景不匹配不应通过');
  assert.equal((await checkCaptcha({
    id: cap.id, answer: cap.answer, scene: 'cloud:login', ip: '127.0.0.1',
  })).ok, true, '正确答案应通过');
  assert.equal((await checkCaptcha({
    id: cap.id, answer: cap.answer, scene: 'cloud:login', ip: '127.0.0.1',
  })).ok, false, '一次性验证码不能重放');
  console.log('OK  zw_captcha 场景隔离 / 错误答案 / 一次性消费');

  assert.ok(passwordPolicy('123456'), '弱口令应被拒绝');
  assert.ok(passwordPolicy('password'), '无数字应被拒绝');
  assert.equal(passwordPolicy('Zw2026pass'), null, '合规密码应通过');
  console.log('OK  密码策略');

  const otpMail = `${tag}@example.test`;
  const cap2 = await newCaptcha('code:register', '127.0.0.1');
  const sent = await requestEmailCode({
    email: otpMail, purpose: 'register', ip: '127.0.0.1',
    captchaId: cap2.id, captchaAnswer: cap2.answer,
  });
  assert.equal(sent.ok, true, `邮箱验证码签发失败：${sent.error}`);
  assert.ok(/^\d{6}$/.test(sent.code || ''));
  const hashRows = await query<any>('SELECT code_hash FROM zw_email_codes WHERE email_lc = ?', [otpMail]);
  assert.notEqual(hashRows[0].code_hash, sent.code, '验证码不能明文入库');
  assert.equal((await consumeEmailCode(otpMail, 'register', '000000')).ok, false);
  assert.equal((await consumeEmailCode(otpMail, 'register', sent.code)).ok, true);
  assert.equal((await consumeEmailCode(otpMail, 'register', sent.code)).ok, false, 'OTP 不能重复使用');
  console.log('OK  zw_email_codes 哈希落库 / 校验 / 防重放');

  const guardKeys = guardSubjects(tag, '127.0.0.1');
  for (let i = 0; i < 5; i++) await guardFailure(guardKeys);
  assert.equal((await guardState(guardKeys)).locked, true, '连续失败后应锁定');
  await guardSuccess(guardKeys);
  assert.equal((await guardState(guardKeys)).locked, false, '成功认证后账号解锁');
  console.log('OK  zw_auth_guard 失败计数 / 锁定 / 解锁');

  await auditAuth({ action: 'smoke_login', subject: tag, ip: '127.0.0.1', ua: 'db-smoke', ok: false, reason: '冒烟测试' });
  const audits = await query<any>('SELECT reason FROM zw_auth_audit WHERE subject = ?', [tag]);
  assert.ok(audits.length >= 1, '认证审计应落库');
  console.log('OK  zw_auth_audit 审计日志落库');

  // 清理
  await exec('DELETE FROM zw_users WHERE id = ?', [realUid]);
  await exec('DELETE FROM zw_history WHERE owner IN (?,?)', [owner, `u:${realUid}`]);
  await exec('DELETE FROM zw_orders WHERE uid = ?', [realUid]);
  await exec('DELETE FROM zw_local_vault WHERE owner = ?', [owner]);
  await exec('DELETE FROM zw_cloud_users WHERE id = ?', [cloudUid]);
  await exec('DELETE FROM zw_shares WHERE owner = ?', [owner]);
  await exec('DELETE FROM zw_user_sessions WHERE user_id = ?', [realUid]);
  await exec('DELETE FROM zw_chart_snapshots WHERE owner = ?', [owner]);
  await exec('DELETE FROM zw_user_settings WHERE owner = ?', [owner]);
  await exec('DELETE FROM zw_reading_cache WHERE cache_key = ?', ['smoke-reading']);
  await exec('DELETE FROM zw_api_usage WHERE owner = ?', [owner]);
  await exec('DELETE FROM zw_rate_limits WHERE bucket = ?', [tag]);
  await exec('DELETE FROM zw_captcha WHERE id IN (?,?)', [cap.id, cap2.id]);
  await exec('DELETE FROM zw_email_codes WHERE email_lc = ?', [otpMail]);
  await exec('DELETE FROM zw_auth_guard WHERE subject IN (?)', [guardKeys]);
  await exec('DELETE FROM zw_auth_audit WHERE subject = ?', [tag]);
  console.log('\n全部冒烟测试通过，测试数据已清理');
}

main().then(() => process.exit(0)).catch(e => { console.error('SMOKE FAIL', e); process.exit(1); });
