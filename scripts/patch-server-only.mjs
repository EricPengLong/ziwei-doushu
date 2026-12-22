/**
 * 本地回归测试补丁（仅测试用，不影响线上构建）
 *
 * `lib/ziwei/patterns.ts` 顶部 import 'server-only'，而 npm 上的 server-only
 * 是被 bundler 替换用的哨兵包，在 Node 里直接 import 会主动抛错。
 * tsx 跑回归测试时不需要这个哨兵，所以把该文件替换为空存根。
 * npm install / npm ci 会还原原文件，因此每次 npm test 前自动执行一次。
 */
import fs from 'node:fs';
import path from 'node:path';

const file = path.join(process.cwd(), 'node_modules', 'server-only', 'index.js');
const stub = '// local test stub (kept by scripts/patch-server-only.mjs)\n';
try {
  if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes('local test stub')) {
    fs.writeFileSync(file, stub, 'utf8');
    console.log('[patch] server-only 已替换为空存根（仅供 tsx 回归测试）');
  }
} catch (e) {
  console.warn('[patch] 跳过：', e.message);
}
