/**
 * v4.0 解读数据集按需查询器
 *
 * 数据集是 zstd 压缩的 JSON Lines（每年约 2MB / 解压后 700MB+），全量解压
 * 42 年要 30GB 磁盘，因此这里采用「流式解压 + 前缀定位」：
 *   - spawn zstd -d --long=27 -q -c，逐行读，只在命中键时才 JSON.parse
 *   - 命中即杀掉解压进程，避免继续吐 700MB
 *   - 结果做内存 LRU 缓存，同一张盘第二次查询零 I/O
 *   - 同一键的并发请求合并为一个解压进程
 *   - 持久化缓存落在 MySQL zhiwei.zw_reading_cache，容器重建后仍免冷解压
 *
 * 数据集本体是只读静态文件；单次冷查询约 0.5–2 秒（取决于键在年份文件中的位置）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { RowDataPacket } from 'mysql2/promise';
import { DATASET_TAG, TOPIC_KEYS, type TopicKey } from './meta';
import { query, exec, sqlNow } from '@/lib/server/mysql';

export { DATASET_TAG, TOPIC_KEYS, TOPIC_LABELS, RELATIVE_TOPICS, makeKey } from './meta';
export type { TopicKey } from './meta';

export interface Reading {
  key: string;
  year: number;
  mainStar: string | null;
  topics: Record<TopicKey, string>;
  charCounts: Record<string, number>;
  totalChars: number;
  source: string;
}

export function datasetDir(): string {
  return process.env.ZIWEI_DATASET_DIR || path.join(process.cwd(), 'dataset-v4');
}

/** 已下载的年份（按 dataset-v4/year-*.jsonl.zst 文件） */
export function availableYears(): number[] {
  const dir = datasetDir();
  if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) return [];
  return fs.readdirSync(/*turbopackIgnore: true*/ dir)
    .map(f => /^year-(\d{4})\.jsonl\.zst$/.exec(f))
    .filter((m): m is RegExpExecArray => !!m)
    .map(m => Number(m[1]))
    .filter(y => fs.statSync(path.join(dir, `year-${y}.jsonl.zst`)).size > 1000)
    .sort((a, b) => a - b);
}

function findZstd(): string | null {
  const candidates = [
    process.env.ZSTD_PATH,
    path.join(process.cwd(), 'bin', process.platform === 'win32' ? 'zstd.exe' : 'zstd'),
    path.resolve(process.cwd(), '..', 'zstd-v1.5.7-win64', 'zstd.exe'),
    process.platform !== 'win32' ? '/usr/bin/zstd' : null,
  ].filter((v): v is string => !!v);
  for (const c of candidates) {
    if (c === 'zstd' || c === '/usr/bin/zstd') return c; // 交给 PATH 解析
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const MAX_CACHE = 24;
const cache = new Map<string, Reading>();
const inflight = new Map<string, Promise<Reading | null>>();
let lastError = '';

/** 首次冷查询时把数据库里的最近 24 条解读灌回内存 LRU */
let cacheLoaded: Promise<void> | null = null;
function ensureCacheLoaded(): Promise<void> {
  if (!cacheLoaded) {
    cacheLoaded = (async () => {
      try {
        const rows = await query<RowDataPacket>(
          'SELECT cache_key, payload FROM zw_reading_cache ORDER BY updated_at DESC LIMIT ?',
          [MAX_CACHE],
        );
        for (const r of rows) {
          try {
            const v = JSON.parse(String(r.payload)) as Reading;
            if (v?.key === r.cache_key && v?.topics) cache.set(v.key, v);
          } catch { /* 单条脏数据跳过 */ }
        }
      } catch { /* 数据库不可用时只走内存缓存 */ }
    })();
  }
  return cacheLoaded;
}

/** 命中后写回数据库；失败不影响本次查询 */
async function persistReading(key: string, value: Reading): Promise<void> {
  try {
    await exec(
      `INSERT INTO zw_reading_cache (cache_key, payload, updated_at) VALUES (?,?,?)
       ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)`,
      [key, JSON.stringify(value), sqlNow()],
    );
    void exec(
      `DELETE FROM zw_reading_cache WHERE cache_key NOT IN
       (SELECT cache_key FROM (SELECT cache_key FROM zw_reading_cache
        ORDER BY updated_at DESC LIMIT ?) t)`,
      [MAX_CACHE],
    ).catch(() => {});
  } catch { /* 缓存写库失败不影响查询 */ }
}

export function lastReaderError(): string {
  return lastError;
}

function toReading(raw: Record<string, unknown>, key: string, year: number): Reading {
  const topics = {} as Record<TopicKey, string>;
  const c = (raw.c || {}) as Record<string, string>;
  for (const k of TOPIC_KEYS) topics[k] = c[k] || '';
  const charCounts = (raw.t || {}) as Record<string, number>;
  const totalChars = TOPIC_KEYS.reduce((s, k) => s + (charCounts[k] || 0), 0);
  return {
    key,
    year,
    mainStar: (raw.ms as string | null) ?? null,
    topics,
    charCounts,
    totalChars,
    source: DATASET_TAG,
  };
}

function scanYear(key: string, year: number): Promise<Reading | null> {
  return new Promise(resolve => {
    const zstd = findZstd();
    if (!zstd) {
      lastError = '未找到 zstd：请把 zstd.exe 放到 bin/，或设置 ZSTD_PATH';
      resolve(null);
      return;
    }
    const file = path.join(datasetDir(), `year-${year}.jsonl.zst`);
    if (!fs.existsSync(file)) {
      lastError = `年份 ${year} 的数据集未下载`;
      resolve(null);
      return;
    }

    const child = spawn(/*turbopackIgnore: true*/ zstd, ['-d', '--long=27', '-q', '-c', file], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    if (!child.stdout) {
      lastError = '无法打开 zstd 输出流';
      resolve(null);
      return;
    }

    let done = false;
    let stderr = '';
    child.stderr?.on('data', c => { stderr += String(c).slice(0, 500); });
    const finish = (value: Reading | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { rl.close(); } catch { /* noop */ }
      try { child.stdout?.destroy(); } catch { /* noop */ }
      try { child.kill(); } catch { /* noop */ }
      if (!value && stderr) lastError = `zstd: ${stderr.slice(0, 200)}`;
      resolve(value);
    };
    const timer = setTimeout(() => {
      lastError = '数据集查询超时（20s）';
      finish(null);
    }, 20_000);

    const prefix = `{"k":"${key}"`;
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      if (done) return;
      if (!line.startsWith(prefix)) return;
      try {
        finish(toReading(JSON.parse(line) as Record<string, unknown>, key, year));
      } catch {
        lastError = '数据集记录解析失败';
        finish(null);
      }
    });
    rl.on('close', () => finish(null));
    child.on('error', e => { lastError = `zstd 启动失败: ${e.message}`; finish(null); });
    child.stdout.on('error', () => { /* EPIPE 由主动 kill 引起，忽略 */ });
  });
}

/**
 * 查一张盘的 13 维解读。key 格式 YYYY-MM-DD-h-gender，h 为时辰序号 0–11。
 * 返回 null 时可用 lastReaderError() 取原因。
 */
export async function lookupReading(key: string): Promise<Reading | null> {
  const hit = cache.get(key);
  if (hit) return hit;
  await ensureCacheLoaded();
  const fromDb = cache.get(key);
  if (fromDb) return fromDb;
  const pending = inflight.get(key);
  if (pending) return pending;

  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{1,2})-(male|female)$/.exec(key);
  if (!m) { lastError = '键格式不正确'; return null; }
  const year = Number(m[1]);
  const h = Number(m[4]); // m: [full, year, month, day, hour, gender]
  if (h < 0 || h > 11) { lastError = '时辰序号须为 0–11'; return null; }

  const task = scanYear(key, year).then(result => {
    if (result) {
      cache.set(key, result);
      if (cache.size > MAX_CACHE) {
        const oldest = cache.keys().next().value as string;
        cache.delete(oldest);
        void exec('DELETE FROM zw_reading_cache WHERE cache_key = ?', [oldest]).catch(() => {});
      }
      void persistReading(key, result);
    }
    return result;
  }).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

export function cacheSize(): number {
  return cache.size;
}
