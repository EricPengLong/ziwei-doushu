/**
 * 自托管 MySQL 存储层（数据库：zhiwei）
 *
 * 职责：
 *  1. 懒连接 + 连接池（容器内通过 host.docker.internal 连宿主机 127.0.0.1:3306）；
 *  2. 首次启动自动建库、幂等执行 scripts/mysql-schema.sql；
 *  3. 把旧版 Docker 数据卷里的 data/*.json 一次性导入数据库，不丢历史；
 *  4. 统一 UTC 时间字符串转换，避免容器 UTC / 浏览器 UTC+8 导致的时间漂移。
 *
 * 所有业务 SQL 一律参数化；数据库凭据只从服务端环境变量读取。
 */
import fs from 'node:fs';
import path from 'node:path';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';

const DB_NAME = process.env.MYSQL_DATABASE || 'zhiwei';
const DATA_DIR = process.env.ZIWEI_DATA_DIR || path.join(process.cwd(), 'data');

export function mysqlConfig(): { host: string; port: number; user: string; password: string; database: string } {
  return {
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: DB_NAME,
  };
}

/** ISO → MySQL DATETIME(3) 字符串（UTC），不依赖驱动/服务器时区设置 */
export function sqlTime(iso?: string | number | Date | null): string | null {
  if (iso === null || iso === undefined || iso === '') return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace('T', ' ').slice(0, 23);
}

export function sqlNow(): string { return sqlTime(new Date())!; }

/** MySQL DATETIME 字符串（UTC）→ ISO */
export function isoTime(v?: string | Date | null): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).replace(' ', 'T');
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

let pool: Pool | null = null;
let boot: Promise<Pool> | null = null;

function schemaStatements(): string[] {
  const file = path.join(process.cwd(), 'scripts', 'mysql-schema.sql');
  const raw = fs.readFileSync(file, 'utf8');
  return raw
    .split(/\r?\n/)
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map(s => s.trim())
    .filter(s => s && !/^CREATE DATABASE/i.test(s) && !/^USE\s/i.test(s));
}

function readLegacy(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DATA_DIR, file), 'utf8'));
  } catch { return null; }
}

/** 旧 JSON 数据按表分别判空导入：重复启动不会产生重复行，也不会因为空目录而漏掉后续数据 */
async function importLegacy(p: Pool): Promise<void> {
  const empty = async (table: string): Promise<boolean> => {
    const [r] = await p.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM \`${table}\``);
    return Number(r[0]?.n || 0) === 0;
  };
  let n = 0;

  const users = readLegacy('users.json')?.users;
  if (Array.isArray(users) && await empty('zw_users')) {
    for (const u of users) {
      if (!u?.id || !u?.username) continue;
      await p.query(
        `INSERT IGNORE INTO zw_users
         (id, username, username_lc, salt, password_hash, member, plan, member_expire_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [u.id, u.username, String(u.username).toLowerCase(), u.salt || '', u.hash || '',
          u.member ? 1 : 0, u.plan || null, sqlTime(u.memberExpireAt),
          sqlTime(u.createdAt) || sqlNow(), sqlNow()],
      );
      n++;
    }
  }

  const orders = readLegacy('orders.json')?.orders;
  if (Array.isArray(orders) && await empty('zw_orders')) {
    for (const o of orders) {
      if (!o?.id || !o?.uid) continue;
      await p.query(
        `INSERT IGNORE INTO zw_orders
         (id, uid, plan, title, amount_cents, status, pay_method, created_at, paid_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [o.id, o.uid, o.plan || 'month', o.title || '', o.amountCents || 0,
          o.status || 'pending', o.payMethod || 'demo',
          sqlTime(o.createdAt) || sqlNow(), sqlTime(o.paidAt)],
      );
      n++;
    }
  }

  const history = readLegacy('history.json')?.items;
  if (Array.isArray(history) && await empty('zw_history')) {
    for (const h of history) {
      if (!h?.id || !h?.owner) continue;
      await p.query(
        `INSERT IGNORE INTO zw_history
         (id, owner, chart_key, name, label, birth, note, tags, favorite, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [h.id, h.owner, h.key || '', h.name || '', h.label || '',
          JSON.stringify(h.birth || {}), h.note || null,
          h.tags ? JSON.stringify(h.tags) : null, h.favorite ? 1 : 0,
          sqlTime(h.createdAt) || sqlNow()],
      );
      n++;
    }
  }

  const vaults = readLegacy('vault.json');
  if (vaults && typeof vaults === 'object' && await empty('zw_local_vault')) {
    for (const [owner, v] of Object.entries(vaults)) {
      if (!v || typeof v !== 'object') continue;
      await p.query(
        `INSERT IGNORE INTO zw_local_vault (owner, vault, updated_at) VALUES (?,?,?)`,
        [owner.slice(0, 80), JSON.stringify(v), sqlTime((v as any).updatedAt) || sqlNow()],
      );
      n++;
    }
  }

  const shares = readLegacy('shares.json');
  if (shares && typeof shares === 'object' && await empty('zw_shares')) {
    for (const [token, s] of Object.entries(shares)) {
      const row = s as any;
      if (!row || !token) continue;
      await p.query(
        `INSERT IGNORE INTO zw_shares
         (token, owner, cloud_user_id, owner_name, title, chart_key, kind, snapshot, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [token.slice(0, 32), (row.owner || 'legacy').slice(0, 80), null, row.owner_name || null,
          String(row.title || '').slice(0, 120), String(row.chart_key || '').slice(0, 64),
          String(row.kind || 'chart').slice(0, 24), JSON.stringify(row.snapshot || {}),
          sqlTime(row.created_at) || sqlNow()],
      );
      n++;
    }
  }

  await p.query(
    `INSERT INTO zw_schema_meta (\`key\`, value, updated_at) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)`,
    ['legacy_import_v1', `rows=${n}`, sqlNow()],
  );
}

/**
 * 全库化 v2 的一次性导入：把旧版散落在 data/ 目录里的运营统计、断语缓存与
 * 会话签名密钥搬进 MySQL。用独立的 meta key 标记，已跑过 v1 的库也会执行。
 */
async function importLegacyV2(p: Pool): Promise<void> {
  const [meta] = await p.query<RowDataPacket[]>(
    'SELECT value FROM zw_schema_meta WHERE `key` = ?', ['legacy_import_v2'],
  );
  if (meta.length) return;
  let n = 0;

  const stats = readLegacy('stats.json')?.days;
  if (stats && typeof stats === 'object') {
    const [c] = await p.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM zw_api_usage');
    if (Number(c[0]?.n || 0) === 0) {
      for (const [day, bucket] of Object.entries<any>(stats)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !bucket || typeof bucket !== 'object') continue;
        // 站点总量单独存在 __site__ 身份下，配额只按真实 owner 统计，二者互不干扰
        const site = { ...(bucket.total || {}) };
        for (const [scope, count] of Object.entries<number>(site)) {
          await p.query(
            `INSERT INTO zw_api_usage (\`day\`, owner, scope, total, errors, updated_at)
             VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE total = VALUES(total), errors = VALUES(errors)`,
            [day, '__site__', String(scope).slice(0, 24), Number(count) || 0,
              Number(bucket.errors?.[scope]) || 0, sqlNow()],
          );
          n++;
        }
        for (const [owner, scopes] of Object.entries<any>(bucket.byOwner || {})) {
          if (!scopes || typeof scopes !== 'object') continue;
          for (const [scope, count] of Object.entries<number>(scopes)) {
            await p.query(
              `INSERT INTO zw_api_usage (\`day\`, owner, scope, total, errors, updated_at)
               VALUES (?,?,?,?,0,?) ON DUPLICATE KEY UPDATE total = VALUES(total)`,
              [day, String(owner).slice(0, 80), String(scope).slice(0, 24), Number(count) || 0, sqlNow()],
            );
            n++;
          }
        }
      }
    }
  }

  const readings = readLegacy('reading-cache.json');
  if (readings && typeof readings === 'object') {
    const [c] = await p.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM zw_reading_cache');
    if (Number(c[0]?.n || 0) === 0) {
      for (const [key, value] of Object.entries<any>(readings)) {
        if (!value?.topics || !key) continue;
        await p.query(
          'INSERT IGNORE INTO zw_reading_cache (cache_key, payload, updated_at) VALUES (?,?,?)',
          [String(key).slice(0, 64), JSON.stringify(value), sqlNow()],
        );
        n++;
      }
    }
  }

  // 旧 HMAC cookie 的签名密钥：入库后兼容期内仍能校验，之后可安全删除该文件
  try {
    const secret = fs.readFileSync(path.join(DATA_DIR, '.secret'), 'utf8').trim();
    if (secret) {
      await p.query(
        `INSERT INTO zw_schema_meta (\`key\`, value, updated_at) VALUES (?,?,?)
         ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)`,
        ['legacy_session_secret', secret.slice(0, 255), sqlNow()],
      );
      n++;
    }
  } catch { /* 首次部署没有该文件 */ }

  await p.query(
    `INSERT INTO zw_schema_meta (\`key\`, value, updated_at) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)`,
    ['legacy_import_v2', `rows=${n}`, sqlNow()],
  );
}

async function bootstrap(): Promise<Pool> {
  const cfg = mysqlConfig();
  // 先用不指定库的连接建库。应用账号只有 zhiwei.* 的库级 CREATE，
  // 对同名库的 CREATE DATABASE IF NOT EXISTS 恰好够用，其它库名会被拒绝。
  const root = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password,
    charset: 'utf8mb4',
  });
  await root.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME.replace(/[^\w]/g, '')}\`
     CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
  );
  await root.end();

  const p = mysql.createPool({
    ...cfg,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 8,
    maxIdle: 4,
    idleTimeout: 60_000,
    dateStrings: true,
    timezone: 'Z',
    enableKeepAlive: true,
  });
  for (const stmt of schemaStatements()) await p.query(stmt);
  await importLegacy(p);
  await importLegacyV2(p);
  return p;
}

/** 取得连接池；首次调用完成建库、建表与旧数据导入 */
export async function db(): Promise<Pool> {
  if (!boot) boot = bootstrap().catch(e => { boot = null; throw e; });
  return boot;
}

export async function query<T = RowDataPacket>(sql: string, params: unknown[] = []): Promise<T[]> {
  const p = await db();
  const [rows] = await p.query<RowDataPacket[]>(sql, params);
  return rows as T[];
}

export async function exec(sql: string, params: unknown[] = []): Promise<void> {
  const p = await db();
  await p.query(sql, params);
}

/**
 * 匿名可用的轻量连通性检查：只做一次 SELECT 1，不遍历表，
 * 也不返回主机名 / 版本 / 表名等内部指纹。完整明细只对运营看板开放。
 */
export async function mysqlPing(): Promise<{ ok: boolean; database: string }> {
  try {
    const p = await db();
    await p.query('SELECT 1');
    return { ok: true, database: DB_NAME };
  } catch {
    return { ok: false, database: DB_NAME };
  }
}

/** 数据库健康与规模信息，仅供持有 ADMIN_TOKEN 的运营看板使用 */
export async function mysqlStatus(): Promise<{
  ok: boolean; host: string; database: string; version?: string; rows?: Record<string, number>; error?: string;
}> {
  const cfg = mysqlConfig();
  try {
    const p = await db();
    const [v] = await p.query<RowDataPacket[]>('SELECT VERSION() AS v');
    const [tables] = await p.query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?`, [DB_NAME],
    );
    const rows: Record<string, number> = {};
    // information_schema.TABLE_ROWS 是 InnoDB 估算值，看板要精确行数
    for (const t of tables) {
      const name = String(t.name).replace(/[^\w]/g, '');
      const [c] = await p.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM \`${name}\``);
      rows[name] = Number(c[0]?.n) || 0;
    }
    return { ok: true, host: `${cfg.host}:${cfg.port}`, database: DB_NAME, version: String(v[0]?.v || ''), rows };
  } catch (e) {
    return {
      ok: false, host: `${cfg.host}:${cfg.port}`, database: DB_NAME,
      error: (e as Error)?.message || '数据库连接失败',
    };
  }
}

/**
 * 把底层数据库异常翻译成用户能看懂的中文提示。
 * 详细错误只写服务端日志：原样回显会泄露表名、字段名、SQL 片段与主机信息，
 * 是攻击者做注入探测时最省力的信息源。
 */
export function dbError(e: unknown): string {
  const msg = (e as Error)?.message || String(e || '');
  console.error('[db] 数据库操作失败：', msg);
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|connect/i.test(msg)) {
    return '数据库连接失败，请确认 MySQL 容器正在运行（127.0.0.1:3306）';
  }
  return '数据库操作失败，请稍后重试';
}
